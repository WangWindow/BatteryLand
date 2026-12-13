"""Safetensors codec, finiteness checks and context encoding."""

from __future__ import annotations

import numpy as np
import pytest

from batteryland_federated.parameters import (
    decode,
    decode_context,
    encode,
    encode_context,
    ensure_finite,
    non_finite,
)


def test_numpy_codec_round_trips_shape_and_dtype() -> None:
    parameters = {
        "weight": np.arange(6, dtype=np.float32).reshape(2, 3),
        "bias": np.array([1.5, -2.5], dtype=np.float64),
        "steps": np.array(4, dtype=np.int64),
    }

    data = encode(parameters)
    restored = decode(data, prefer_torch=False)

    assert set(restored) == set(parameters)
    for name, value in parameters.items():
        np.testing.assert_array_equal(restored[name], value)
        assert restored[name].dtype == value.dtype
        assert restored[name].shape == value.shape


def test_torch_codec_round_trips_when_torch_is_available() -> None:
    torch = pytest.importorskip("torch")
    parameters = {
        "weight": torch.arange(6, dtype=torch.float32).reshape(2, 3),
        "bias": torch.tensor([1.5, -2.5], dtype=torch.bfloat16),
        "steps": torch.tensor(4, dtype=torch.int64),
    }

    data = encode(parameters)
    restored = decode(data)

    assert all(isinstance(value, torch.Tensor) for value in restored.values())
    torch.testing.assert_close(restored["weight"], parameters["weight"])
    assert restored["bias"].dtype == torch.bfloat16
    assert restored["steps"].shape == ()
    torch.testing.assert_close(restored["steps"], parameters["steps"])


def test_codec_rejects_empty_and_malformed_payloads() -> None:
    with pytest.raises(ValueError):
        encode({})
    with pytest.raises(ValueError):
        encode({"__batteryland_zero_dim_shapes__": np.zeros(1, dtype=np.uint8)})
    with pytest.raises(ValueError):
        decode(b"")
    with pytest.raises(ValueError):
        decode(b"not a safetensors file", prefer_torch=False)


def test_finiteness_check_works_for_numpy_values() -> None:
    parameters = {
        "ok": np.array([1.0, np.inf]),
        "bad": np.array([np.nan, 0.0]),
    }

    assert non_finite(parameters) == ("ok", "bad")
    with pytest.raises(ValueError, match="ok"):
        ensure_finite(parameters)
    ensure_finite({"ok": np.array([1.0, 2.0])})


def test_finiteness_check_works_for_torch_values() -> None:
    torch = pytest.importorskip("torch")
    parameters = {"bad": torch.tensor([float("nan"), 1.0])}

    assert non_finite(parameters) == ("bad",)
    with pytest.raises(ValueError):
        ensure_finite(parameters)


def test_context_codec_round_trips_tensors_and_scalars() -> None:
    context = {
        "server_control": {"w": np.array([0.5], dtype=np.float32)},
        "client_control": {"w": np.array([-0.5], dtype=np.float32)},
        "round": 3,
        "labels": ["a", "b"],
    }

    encoded = encode_context(context)
    assert isinstance(encoded["tensors"], str)
    assert encoded["values"]["round"] == 3
    assert encoded["values"]["labels"] == ["a", "b"]
    assert encoded["values"]["server_control"]["w"] == {"tensor": "t0"}
    # Tensor content is not serialized as JSON number lists.
    assert "0.5" not in str(encoded["values"])

    restored = decode_context(encoded)
    assert restored["round"] == 3
    assert restored["labels"] == ["a", "b"]
    for key in ("server_control", "client_control"):
        np.testing.assert_array_equal(np.asarray(restored[key]["w"]), np.asarray(context[key]["w"]))


def test_empty_context_round_trips() -> None:
    assert decode_context(encode_context({})) == {}


def test_context_codec_rejects_unknown_fields_and_bad_references() -> None:
    with pytest.raises(ValueError):
        decode_context({"unknown": 1})
    with pytest.raises(ValueError):
        decode_context({"tensors": "!!!", "values": {}})
    with pytest.raises(ValueError, match="不存在"):
        decode_context({"tensors": "", "values": {"x": {"tensor": "missing"}}})
    with pytest.raises(ValueError):
        encode_context({"bad": float("nan")})


def test_context_codec_round_trips_a_nested_column_parameter_name() -> None:
    context = {"client_control": {"layer.weight": np.array([1.0], dtype=np.float32)}}

    restored = decode_context(encode_context(context))

    np.testing.assert_array_equal(
        np.asarray(restored["client_control"]["layer.weight"]), np.array([1.0])
    )


def test_context_codec_round_trips_tensors_inside_nested_values() -> None:
    context = {
        "round": 2,
        "names": ["site-a", "site-b"],
        "nested": [{"value": 1.5, "tensor": np.zeros(2, dtype=np.float32)}],
    }

    restored = decode_context(encode_context(context))

    assert restored["round"] == 2
    assert restored["names"] == ["site-a", "site-b"]
    np.testing.assert_array_equal(
        np.asarray(restored["nested"][0]["tensor"]), np.zeros(2, dtype=np.float32)
    )

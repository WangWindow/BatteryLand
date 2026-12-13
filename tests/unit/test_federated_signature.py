"""Model signature derivation, comparison and fingerprinting."""

from __future__ import annotations

import numpy as np
import pytest

from batteryland_federated.signature import (
    canonical_json,
    differences,
    fingerprint,
    matches,
    signature,
)


def test_signature_describes_numpy_parameters() -> None:
    result = signature(
        {
            "weight": np.zeros((2, 3), dtype=np.float32),
            "bias": np.zeros(3, dtype=np.float64),
            "steps": np.array(4, dtype=np.int32),
        }
    )

    assert result == {
        "weight": {"shape": [2, 3], "dtype": "float32"},
        "bias": {"shape": [3], "dtype": "float64"},
        "steps": {"shape": [], "dtype": "int32"},
    }


def test_signature_uses_torch_dtype_names_when_torch_is_available() -> None:
    torch = pytest.importorskip("torch")

    result = signature({"weight": torch.zeros(2, 3, dtype=torch.bfloat16)})

    assert result == {"weight": {"shape": [2, 3], "dtype": "bfloat16"}}


def test_signature_rejects_values_without_shape_or_dtype() -> None:
    with pytest.raises(ValueError):
        signature({"weight": 1.0})
    with pytest.raises(ValueError):
        signature({})


def test_signature_rejects_empty_parameter_names() -> None:
    with pytest.raises(ValueError):
        signature({"": np.zeros(1)})


def test_fingerprint_is_canonical_and_changes_with_the_model() -> None:
    first = {
        "weight": {"shape": [2], "dtype": "float32"},
        "bias": {"shape": [1], "dtype": "float32"},
    }
    reordered = {
        "bias": {"shape": [1], "dtype": "float32"},
        "weight": {"shape": [2], "dtype": "float32"},
    }

    assert fingerprint(first) == fingerprint(reordered)
    assert canonical_json(first) == canonical_json(reordered)
    assert fingerprint(first) != fingerprint(
        {"weight": {"shape": [3], "dtype": "float32"}, "bias": {"shape": [1], "dtype": "float32"}}
    )
    assert len(fingerprint(first)) == 64


def test_differences_are_readable_and_empty_when_equal() -> None:
    reference = {
        "weight": {"shape": [2], "dtype": "float32"},
        "bias": {"shape": [1], "dtype": "float32"},
    }
    assert differences(reference, dict(reference)) == []
    assert matches(reference, dict(reference))

    candidate = {
        "weight": {"shape": [3], "dtype": "float64"},
        "extra": {"shape": [1], "dtype": "float32"},
    }
    messages = differences(reference, candidate)
    joined = "\n".join(messages)
    assert "缺少参数：bias" in joined
    assert "多出参数：extra" in joined
    assert "参数 'weight' 的形状不一致" in joined
    assert "[2]" in joined and "[3]" in joined
    assert "数据类型不一致" in joined
    assert not matches(reference, candidate)

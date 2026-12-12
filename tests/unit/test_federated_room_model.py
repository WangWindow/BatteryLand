"""Initial federated room models: seeding, source conversion and atomic writes."""

from __future__ import annotations

import hashlib
import json
import os
import sys
import types
from pathlib import Path
from typing import Any

import pytest

from batteryland.providers.deeplatform import bridge
from batteryland.providers.deeplatform.provider import operations


class _Tensor:
    """A tensor stand-in that records the conversion applied before encoding."""

    def __init__(self, shape: tuple[int, ...], value: float) -> None:
        self.shape = shape
        self.value = value
        self.calls: list[str] = []

    def detach(self) -> _Tensor:
        self.calls.append("detach")
        return self

    def cpu(self) -> _Tensor:
        self.calls.append("cpu")
        return self

    def contiguous(self) -> _Tensor:
        self.calls.append("contiguous")
        return self


class _Model:
    def __init__(self, state: dict[str, _Tensor]) -> None:
        self._state = state

    def state_dict(self) -> dict[str, _Tensor]:
        return dict(self._state)


class _Writer:
    def __init__(self, *, fail_after_write: bool = False) -> None:
        self.states: list[dict[str, Any]] = []
        self.fail_after_write = fail_after_write

    def save_file(self, state: dict[str, _Tensor], filename: str) -> None:
        self.states.append(dict(state))
        payload = {
            name: {"shape": list(tensor.shape), "value": tensor.value}
            for name, tensor in state.items()
        }
        Path(filename).write_text(json.dumps(payload, sort_keys=True), encoding="utf-8")
        if self.fail_after_write:
            raise OSError("disk full")


def _install_stubs(
    monkeypatch: pytest.MonkeyPatch,
    writer: _Writer,
    seeds: list[int],
) -> None:
    seed_module = types.ModuleType("utils.seed")
    seed_module.set_seed = seeds.append  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "utils.seed", seed_module)
    writer_module = types.ModuleType("safetensors.torch")
    writer_module.save_file = writer.save_file  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "safetensors.torch", writer_module)


def _config(seed: int = 7) -> dict[str, Any]:
    return {
        "mate": {"seed": seed, "experiment": "room"},
        "model": {"type": "Tiny", "params": {}},
    }


def _state(shapes: dict[str, tuple[int, ...]], value: float = 0.0) -> dict[str, _Tensor]:
    return {name: _Tensor(shape, value) for name, shape in shapes.items()}


def test_dispatch_routes_the_room_model_operation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(bridge, "_prepare_environment", lambda provider, runtime: None)
    calls: list[tuple[dict[str, Any], Path, Path | None]] = []

    def write(config: dict[str, Any], target: Path, source: Path | None = None) -> dict[str, Any]:
        calls.append((config, target, source))
        return {"sha256": "a" * 64, "size": 3}

    monkeypatch.setattr(bridge, "_write_room_model", write)
    config = _config()
    target = tmp_path / "room" / "model.safetensors"
    provider = tmp_path / "provider"
    runtime = tmp_path / "runtime"

    for source in (None, tmp_path / "source.pt"):
        request: dict[str, Any] = {
            "provider_root": str(provider),
            "runtime_root": str(runtime),
            "operation": operations.WRITE_ROOM_MODEL,
            "config": config,
            "target": str(target),
        }
        if source is not None:
            request["source"] = str(source)
        assert bridge.dispatch(request) == {"sha256": "a" * 64, "size": 3}

    assert calls == [(config, target, None), (config, target, tmp_path / "source.pt")]


def test_seeded_generation_encodes_cpu_contiguous_tensors(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    seeds: list[int] = []
    writer = _Writer()
    _install_stubs(monkeypatch, writer, seeds)
    built: list[dict[str, Any]] = []

    def build(config: dict[str, Any]) -> _Model:
        built.append(config)
        return _Model({"weight": _Tensor((2, 2), 1.5), "bias": _Tensor((2,), 0.25)})

    monkeypatch.setattr(bridge, "_build_model", build)
    target = tmp_path / "run" / "model.safetensors"

    result = bridge._write_room_model(_config(11), target)

    assert seeds == [11]
    assert built == [_config(11)]
    assert result == {
        "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
        "size": target.stat().st_size,
    }
    assert os.stat(target).st_mode & 0o777 == 0o600
    [state] = writer.states
    assert list(state) == ["weight", "bias"]
    assert all(tensor.calls == ["detach", "cpu", "contiguous"] for tensor in state.values())


@pytest.mark.parametrize("seed", [None, -1, 2**32, "7", True])
def test_missing_or_invalid_seed_writes_nothing(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, seed: object
) -> None:
    seeds: list[int] = []
    writer = _Writer()
    _install_stubs(monkeypatch, writer, seeds)
    monkeypatch.setattr(
        bridge, "_build_model", lambda config: pytest.fail("model must not be built")
    )
    config = _config()
    if seed is None:
        del config["mate"]["seed"]
    else:
        config["mate"]["seed"] = seed
    target = tmp_path / "run" / "model.safetensors"

    with pytest.raises(ValueError, match="mate.seed"):
        bridge._write_room_model(config, target)

    assert seeds == []
    assert writer.states == []
    assert not target.exists()
    assert not target.parent.exists()


@pytest.mark.parametrize("suffix", [".pt", ".safetensors"])
def test_source_state_is_converted_after_exact_shape_validation(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, suffix: str
) -> None:
    seeds: list[int] = []
    writer = _Writer()
    _install_stubs(monkeypatch, writer, seeds)
    expected = _state({"weight": (2, 2), "bias": (2,)})
    loaded = _state({"bias": (2,), "weight": (2, 2)}, value=4.0)
    loaded_paths: list[Path] = []
    monkeypatch.setattr(bridge, "_build_model", lambda config: _Model(expected))

    def load(path: Path) -> dict[str, _Tensor]:
        loaded_paths.append(path)
        return loaded

    monkeypatch.setattr(bridge, "_load_state", load)
    source = tmp_path / f"source{suffix}"
    source.write_bytes(b"source")
    target = tmp_path / "room" / "model.safetensors"

    result = bridge._write_room_model(_config(), target, source)

    assert loaded_paths == [source]
    assert seeds == []
    assert result == {
        "sha256": hashlib.sha256(target.read_bytes()).hexdigest(),
        "size": target.stat().st_size,
    }
    assert os.stat(target).st_mode & 0o777 == 0o600
    [state] = writer.states
    assert list(state) == ["weight", "bias"]
    assert state["weight"].value == 4.0
    assert state["bias"].value == 4.0


@pytest.mark.parametrize(
    ("expected", "loaded", "message"),
    [
        (
            {"weight": (2, 2), "bias": (2,)},
            {"weight": (2, 2)},
            "missing: bias",
        ),
        (
            {"weight": (2, 2)},
            {"weight": (2, 2), "extra": (1,)},
            "unexpected: extra",
        ),
        (
            {"weight": (2, 2)},
            {"weight": (3, 2)},
            "shape weight: expected [2, 2], got [3, 2]",
        ),
    ],
)
def test_mismatched_source_is_rejected_before_writing(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    expected: dict[str, tuple[int, ...]],
    loaded: dict[str, tuple[int, ...]],
    message: str,
) -> None:
    seeds: list[int] = []
    writer = _Writer()
    _install_stubs(monkeypatch, writer, seeds)
    monkeypatch.setattr(bridge, "_build_model", lambda config: _Model(_state(expected, value=1.0)))
    monkeypatch.setattr(bridge, "_load_state", lambda path: _state(loaded, value=2.0))
    target = tmp_path / "room" / "model.safetensors"
    target.parent.mkdir()
    target.write_bytes(b"previous")

    with pytest.raises(ValueError) as error:
        bridge._write_room_model(_config(), target, tmp_path / "source.pt")

    assert "does not match the configured model" in str(error.value)
    assert message in str(error.value)
    assert writer.states == []
    assert target.read_bytes() == b"previous"
    assert list(target.parent.glob(".*.tmp")) == []


def test_failed_encoding_leaves_the_target_and_no_temporary_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    seeds: list[int] = []
    writer = _Writer(fail_after_write=True)
    _install_stubs(monkeypatch, writer, seeds)
    monkeypatch.setattr(
        bridge, "_build_model", lambda config: _Model(_state({"weight": (2, 2)}, value=1.0))
    )
    target = tmp_path / "room" / "model.safetensors"
    target.parent.mkdir()
    target.write_bytes(b"previous")

    with pytest.raises(OSError, match="disk full"):
        bridge._write_room_model(_config(), target)

    assert target.read_bytes() == b"previous"
    assert list(target.parent.glob(".*.tmp")) == []


def test_relative_paths_are_rejected_before_any_work(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="target must be an absolute path"):
        bridge._write_room_model(_config(), Path("model.safetensors"))

    with pytest.raises(ValueError, match="source must be an absolute path"):
        bridge._write_room_model(_config(), tmp_path / "model.safetensors", Path("source.pt"))


def _tiny_model(torch: Any) -> type[Any]:
    class Tiny(torch.nn.Module):
        def __init__(self) -> None:
            super().__init__()
            self.linear = torch.nn.Linear(4, 2)
            self.register_buffer("count", torch.zeros((), dtype=torch.long))

    return Tiny


def _install_real_seed(monkeypatch: pytest.MonkeyPatch, torch: Any) -> None:
    module = types.ModuleType("utils.seed")
    module.set_seed = torch.manual_seed  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "utils.seed", module)


def test_real_tiny_model_is_deterministic_for_a_seed(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    torch = pytest.importorskip("torch")
    safetensors = pytest.importorskip("safetensors.torch")
    _install_real_seed(monkeypatch, torch)
    tiny = _tiny_model(torch)
    monkeypatch.setattr(bridge, "_build_model", lambda config: tiny())

    first = tmp_path / "first.safetensors"
    second = tmp_path / "second.safetensors"
    other = tmp_path / "other.safetensors"
    first_result = bridge._write_room_model(_config(7), first)
    second_result = bridge._write_room_model(_config(7), second)
    other_result = bridge._write_room_model(_config(8), other)

    assert first.read_bytes() == second.read_bytes()
    assert first_result == second_result
    assert first_result["sha256"] != other_result["sha256"]
    encoded = safetensors.load_file(str(first))
    torch.manual_seed(7)
    expected = tiny().state_dict()
    assert encoded.keys() == expected.keys()
    for name, value in expected.items():
        assert encoded[name].device.type == "cpu"
        assert encoded[name].is_contiguous()
        assert torch.equal(encoded[name], value)
    assert os.stat(first).st_mode & 0o777 == 0o600


def test_real_torch_and_safetensors_sources_are_converted(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    torch = pytest.importorskip("torch")
    safetensors = pytest.importorskip("safetensors.torch")
    tiny = _tiny_model(torch)
    monkeypatch.setattr(bridge, "_build_model", lambda config: tiny())
    torch.manual_seed(3)
    source_state = tiny().state_dict()
    torch_source = tmp_path / "source.pt"
    safetensors_source = tmp_path / "source.safetensors"
    torch.save({"state_dict": source_state}, torch_source)
    safetensors.save_file(source_state, str(safetensors_source))

    for source in (torch_source, safetensors_source):
        target = tmp_path / f"converted-{source.suffix}.safetensors"
        bridge._write_room_model(_config(), target, source)
        encoded = safetensors.load_file(str(target))
        assert encoded.keys() == source_state.keys()
        for name, value in source_state.items():
            assert torch.equal(encoded[name], value)
        assert os.stat(target).st_mode & 0o777 == 0o600

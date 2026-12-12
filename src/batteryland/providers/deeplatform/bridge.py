"""Standalone JSON control bridge; runnable without importing the API package."""

from __future__ import annotations

import base64
import fcntl
import hashlib
import importlib
import importlib.util
import json
import keyword
import os
import secrets
import sys
import traceback
from contextlib import redirect_stdout
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import Any


def run_directory_name(now: datetime | None = None) -> str:
    """A sortable run name that does not repeat the experiment id.

    Existing runs keep their old ``<experiment>_<timestamp>_<micros>_<pid>``
    names and stay readable through their receipts; only new runs use this.
    """
    moment = now or datetime.now()
    return f"{moment:%Y%m%d_%H%M%S_%f}_{secrets.token_hex(4)}"


def _rename_run_directory(directory: Path) -> Path:
    """Move a freshly prepared run to ``runs/<timestamp>_<token>``.

    The framework creates the directory itself; renaming it immediately keeps
    the framework untouched while making the on-disk name independent of the
    experiment id.
    """
    for _ in range(32):
        candidate = directory.parent / run_directory_name()
        if candidate.exists():
            continue
        try:
            directory.rename(candidate)
        except FileExistsError:
            continue
        return candidate
    raise RuntimeError(f"Could not allocate a unique run directory below {directory.parent}")


def runtime_identity() -> dict[str, str]:
    return {
        "executable": sys.executable,
        "prefix": sys.prefix,
        "python_version": sys.version.split()[0],
    }


def definitions(provider: Path, runtime: Path) -> list[dict[str, Any]]:
    module = importlib.import_module("tools.component_upload")
    found = []
    for value in module.ComponentStore(project_root=runtime).list_components():
        value = dict(value)
        value["origin"] = "uploaded" if "uploaded" in Path(value["path"]).parts else "builtin"
        value["source_hash"] = hashlib.sha256((runtime / value["path"]).read_bytes()).hexdigest()
        found.append(value)
    return sorted(found, key=lambda value: (value["scope"], value["type"]))


def _component_filename(filename: str) -> str:
    if (
        not isinstance(filename, str)
        or not filename.endswith(".py")
        or "/" in filename
        or "\\" in filename
        or not filename[:-3].isidentifier()
        or filename.startswith("_")
        or keyword.iskeyword(filename[:-3])
    ):
        raise ValueError("文件名必须是公开的 Python 模块名，例如 my_model.py")
    return filename


def _update_component(provider: Path, runtime: Path, request: dict[str, Any]) -> dict[str, Any]:
    """Replace one uploaded source while keeping its registration set stable."""
    module = importlib.import_module("tools.component_upload")
    scope = str(request["scope"]).casefold()
    name = str(request["type"]).casefold()
    filename = _component_filename(request["filename"])
    content = base64.b64decode(request["content"], validate=True)
    if not content:
        return {"bridge_error": "invalid_input", "message": "组件文件不能为空"}
    if len(content) > request["limit"]:
        return {
            "bridge_error": "invalid_input",
            "message": f"组件文件不能超过 {request['limit']} 字节",
        }
    relative = (Path("components/uploaded") / scope / filename).as_posix()
    declarations = module.inspect_component_source(content, Path(relative))
    keys = {(item.scope, item.type) for item in declarations}
    if (scope, name) not in keys:
        return {
            "bridge_error": "conflict",
            "message": f"更新后的源码不再注册 {scope}.{name}",
        }
    existing = definitions(provider, runtime)
    target = [item for item in existing if (item["scope"], item["type"]) == (scope, name)]
    if len(target) != 1:
        return {"bridge_error": "not_found", "message": f"{scope}.{name} 不是已安装的组件"}
    old_path = target[0]["path"]
    if "uploaded" not in Path(old_path).parts:
        return {
            "bridge_error": "invalid_input",
            "message": "只有上传的组件可以更新，provider 组件请通过 provider 升级",
        }
    old_keys = {(item["scope"], item["type"]) for item in existing if item["path"] == old_path}
    if keys != old_keys:
        return {
            "bridge_error": "conflict",
            "message": "更新源码必须保持原有组件的 scope 和 type 不变",
        }
    other_keys = {(item["scope"], item["type"]) for item in existing if item["path"] != old_path}
    if keys & other_keys:
        return {"bridge_error": "conflict", "message": "更新的组件类型已被其他源码注册"}
    destination = runtime / relative
    if old_path != relative and (destination.exists() or destination.is_symlink()):
        return {"bridge_error": "conflict", "message": f"{relative} 已存在，不允许覆盖"}
    old_destination = runtime / old_path
    if old_destination.is_symlink():
        return {
            "bridge_error": "conflict",
            "message": "原有组件源码是符号链接，无法替换",
        }
    parent = destination.parent
    current = runtime
    for part in relative.split("/")[:-1]:
        current = current / part
        if current.is_symlink():
            return {"bridge_error": "invalid_input", "message": "上传目录不能经过符号链接"}
    lock_fd = os.open(runtime / ".registry.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(lock_fd, "rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        parent.mkdir(parents=True, exist_ok=True)
        # ``_prepare_environment`` puts the BatteryLand source root on sys.path,
        # so the shared helper is importable even though this script runs outside
        # the backend package.
        from batteryland.common.atomic import replace_bytes

        replace_bytes(destination, content, mode=0o644, fsync=True)
        if old_path != relative:
            old_destination.unlink(missing_ok=True)
    return {
        "path": relative,
        "sha256": hashlib.sha256(content).hexdigest(),
        "activation": "next_experiment",
        "components": [asdict(item) for item in declarations],
    }


def _operations_module() -> Any:
    """Load the shared operation names without importing the API package."""
    name = "_batteryland_provider_operations"
    if name in sys.modules:
        return sys.modules[name]
    path = Path(__file__).with_name("provider") / "operations.py"
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Provider operation module is unavailable: {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        sys.modules.pop(name, None)
        raise
    return module


def _load_state(path: Path) -> dict[str, Any]:
    torch = importlib.import_module("torch")
    if path.suffix.casefold() == ".safetensors":
        module = importlib.import_module("safetensors.torch")
        state = module.load_file(str(path), device="cpu")
    else:
        value = torch.load(path, map_location="cpu", weights_only=True)
        state = value.get("state_dict", value) if isinstance(value, dict) else value
    if not isinstance(state, dict) or not all(
        isinstance(key, str) and isinstance(value, torch.Tensor) for key, value in state.items()
    ):
        raise ValueError("Checkpoint must contain a tensor state_dict")
    for prefix in ("module.", "_orig_mod."):
        if state and all(key.startswith(prefix) for key in state):
            state = {key[len(prefix) :]: value for key, value in state.items()}
    return state


def _resolve(value: Any, context: dict[str, Any]) -> Any:
    if isinstance(value, dict):
        return {key: _resolve(item, context) for key, item in value.items()}
    if isinstance(value, list):
        return [_resolve(item, context) for item in value]
    if isinstance(value, tuple):
        return tuple(_resolve(item, context) for item in value)
    if isinstance(value, str) and value.startswith("@") and len(value) > 1:
        return context[value[1:]]
    return value


def _build_model(config: dict[str, Any]) -> Any:
    importlib.import_module("core.register.autodiscover").autodiscover_components()
    model_spec = config.get("model")
    if not isinstance(model_spec, dict):
        raise ValueError("Configuration has no model section")
    model_type = model_spec.get("type")
    if not isinstance(model_type, str) or not model_type:
        raise ValueError("Configuration has no model type")
    params = model_spec.get("params")
    params = params if isinstance(params, dict) else {}
    context = {**config.get("mate", {}), **config}
    registry = importlib.import_module("core.register.registryhub").R
    factory = registry.model.get(model_type)
    if factory is None:
        raise ValueError(f"Model {model_type!r} is not registered by the provider")
    model = factory(**_resolve(params, context))
    if not hasattr(model, "state_dict"):
        raise TypeError(f"Model {model_type!r} did not construct a torch module")
    return model


def _state_differences(config: dict[str, Any], weights_path: Path) -> dict[str, Any]:
    model = _build_model(config)
    target = model.state_dict()
    state = _load_state(weights_path)
    expected = set(target)
    actual = set(state)
    missing = sorted(expected - actual)
    unexpected = sorted(actual - expected)
    mismatched = [
        (name, tuple(target[name].shape), tuple(state[name].shape))
        for name in sorted(expected & actual)
        if tuple(target[name].shape) != tuple(state[name].shape)
    ]
    differences: list[dict[str, Any]] = [
        {"name": name, "reason": "missing"} for name in missing[:10]
    ]
    differences.extend({"name": name, "reason": "unexpected"} for name in unexpected[:10])
    differences.extend(
        {
            "name": name,
            "reason": "shape",
            "expected": list(expected_shape),
            "actual": list(actual_shape),
        }
        for name, expected_shape, actual_shape in mismatched[:10]
    )
    return {
        "matches": not (missing or unexpected or mismatched),
        "differences": differences,
        "missing": missing,
        "unexpected": unexpected,
        "shape_mismatches": len(mismatched),
        "model_type": config.get("model", {}).get("type"),
    }


def _inspect_weights(path: Path) -> dict[str, Any]:
    state = _load_state(path)
    return {
        "format": "safetensors" if path.suffix.casefold() == ".safetensors" else "torch",
        "tensor_count": len(state),
        "names": sorted(state)[:200],
    }


def _write_pretrain(source: Path, target: Path) -> dict[str, Any]:
    state = _load_state(source)
    target.parent.mkdir(parents=True, exist_ok=True)
    module = importlib.import_module("safetensors.torch")
    module.save_file(
        {key: value.detach().cpu().contiguous() for key, value in state.items()}, str(target)
    )
    with target.open("rb") as stream:
        checksum = hashlib.file_digest(stream, "sha256").hexdigest()
    return {"sha256": checksum, "size": target.stat().st_size}


def _require_absolute(path: Path, label: str) -> Path:
    """Keep room-model paths anchored to the controller's managed location."""
    if not path.is_absolute():
        raise ValueError(f"{label} must be an absolute path")
    return path


def _room_model_seed(config: dict[str, Any]) -> int:
    mate = config.get("mate")
    seed = mate.get("seed") if isinstance(mate, dict) else None
    if type(seed) is not int or not 0 <= seed < 2**32:
        raise ValueError("Configuration requires mate.seed between 0 and 2**32 - 1")
    return seed


def _require_matching_state(expected: dict[str, Any], actual: dict[str, Any]) -> None:
    """Refuse a checkpoint whose tensor names or shapes differ from the model."""
    missing = sorted(set(expected) - set(actual))
    unexpected = sorted(set(actual) - set(expected))
    mismatched = [
        (name, tuple(expected[name].shape), tuple(actual[name].shape))
        for name in sorted(set(expected) & set(actual))
        if tuple(expected[name].shape) != tuple(actual[name].shape)
    ]
    if not (missing or unexpected or mismatched):
        return
    details: list[str] = []
    if missing:
        details.append(f"missing: {', '.join(missing[:5])}")
    if unexpected:
        details.append(f"unexpected: {', '.join(unexpected[:5])}")
    details.extend(
        f"shape {name}: expected {list(expected_shape)}, got {list(actual_shape)}"
        for name, expected_shape, actual_shape in mismatched[:5]
    )
    raise ValueError("Checkpoint does not match the configured model; " + "; ".join(details))


def _write_room_model(
    config: dict[str, Any], target: Path, source: Path | None = None
) -> dict[str, Any]:
    """Create the safetensors model a federated room starts from.

    Without ``source`` the provider model is seeded exactly as a training run
    would seed it and its initial state is written.  With ``source`` an
    existing torch or safetensors state dict is converted, but only after its
    tensor names and shapes match the configured model.  The target is replaced
    atomically, so a validation or encoding failure leaves no partial file.
    """
    if not isinstance(config, dict):
        raise ValueError("Room model configuration must be an object")
    target = _require_absolute(target, "Room model target")
    source = None if source is None else _require_absolute(source, "Room model source")
    if source is None:
        importlib.import_module("utils.seed").set_seed(_room_model_seed(config))
        state = _build_model(config).state_dict()
    else:
        expected = _build_model(config).state_dict()
        loaded = _load_state(source)
        _require_matching_state(expected, loaded)
        state = {name: loaded[name] for name in expected}
    # The room protocol receives a CPU safetensors file; detaching also keeps
    # autograd metadata and device placement out of the encoded state.
    state = {name: value.detach().cpu().contiguous() for name, value in state.items()}
    module = importlib.import_module("safetensors.torch")
    from batteryland.common.atomic import atomic_replace_path

    with atomic_replace_path(target, mode=0o600, fsync=True) as temporary:
        module.save_file(state, str(temporary))
    with target.open("rb") as stream:
        checksum = hashlib.file_digest(stream, "sha256").hexdigest()
    return {"sha256": checksum, "size": target.stat().st_size}


def _prepare_environment(provider: Path, runtime: Path) -> None:
    """Make the project-local runtime the import root for every request."""
    for folder in ["components", "task"]:
        (runtime / folder).mkdir(parents=True, exist_ok=True)
    paths = [str(runtime), str(provider)]
    # The federated task and the shared registration helper live in the
    # BatteryLand package that ships this bridge.  Keep that source root
    # importable just as runner.py does for execution.
    source_root = Path(__file__).resolve().parents[3]
    if (source_root / "batteryland").is_dir():
        paths.append(str(source_root))
    for path in paths:
        while path in sys.path:
            sys.path.remove(path)
    sys.path[:0] = paths
    os.chdir(runtime)


def dispatch(request: dict[str, Any]) -> Any:
    provider = Path(request["provider_root"]).resolve()
    runtime = Path(request["runtime_root"]).resolve()
    _prepare_environment(provider, runtime)
    operation = request["operation"]
    operations = _operations_module()
    if operation == operations.INSPECT:
        return definitions(provider, runtime)
    if operation == operations.UPLOAD:
        module = importlib.import_module("tools.component_upload")
        lock_fd = os.open(runtime / ".registry.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
        with os.fdopen(lock_fd, "rb") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            existing = {(item["scope"], item["type"]) for item in definitions(provider, runtime)}
            content = base64.b64decode(request["content"], validate=True)
            declarations = module.inspect_component_source(content, Path(request["filename"]))
            if any((item.scope, item.type) in existing for item in declarations):
                return {"bridge_error": "conflict", "message": "Component type already exists"}
            result = module.ComponentStore(
                project_root=runtime, max_upload_bytes=request["limit"]
            ).upload(request["scope"], request["filename"], content)
        return result
    if operation == operations.UPDATE:
        return _update_component(provider, runtime, request)
    if operation == operations.CATALOG:
        module = importlib.import_module("core.register.catalog")
        if request.get("scope") is not None and request.get("type") is not None:
            return module.get_component_schema(request["scope"], request["type"])
        return module.get_catalog()
    if operation == operations.INSPECT_CHECKPOINT:
        return _inspect_weights(Path(request["weights_path"]))
    if operation == operations.CHECK_CHECKPOINT:
        return _state_differences(request["config"], Path(request["weights_path"]))
    if operation == operations.WRITE_PRETRAIN:
        return _write_pretrain(Path(request["source"]), Path(request["target"]))
    if operation == operations.WRITE_ROOM_MODEL:
        source = request.get("source")
        return _write_room_model(
            request["config"],
            Path(request["target"]),
            None if source is None else Path(source),
        )
    if operation == operations.CONFIG_SCHEMA:
        module = importlib.import_module("core.config.json_schema")
        return module.get_json_schema()
    frame_module = importlib.import_module("frame.frame")
    if operation == operations.VALIDATE:
        frame = frame_module.Frame()
        config = request["config"]
        frame.check(config, validate_registry=False)
        importlib.import_module("core.register.autodiscover").autodiscover_components()
        # The federated task is not in the provider task table; the runner and
        # this bridge install it through the same in-process helper.
        registry = importlib.import_module("batteryland.providers.deeplatform.federated.registry")
        registry.install_federated_task_for(config)
        frame.check(config)
        torch = importlib.import_module("torch")
        device = config["mate"]["device"]
        if device.startswith("cuda:"):
            index = int(device.split(":")[1])
            if not torch.cuda.is_available() or index >= torch.cuda.device_count():
                return {
                    "bridge_error": "integration_precondition_failed",
                    "message": "Requested CUDA device is unavailable",
                }
        return {
            "valid": True,
            "errors": [],
            "warnings": [],
            "components": definitions(provider, runtime),
        }
    if operation == operations.PREPARE:
        frame = frame_module.Frame()
        frame.prepare(request["config_path"])
        directory = _rename_run_directory(Path(frame.context.__experiment_path__).resolve())
        frame.context["__experiment_path__"] = str(directory)
        return {
            "experiment_id": request["experiment_id"],
            "directory": str(directory),
            "config_sha256": hashlib.sha256((directory / "config.yaml").read_bytes()).hexdigest(),
            "runtime": runtime_identity(),
        }
    raise ValueError("Unsupported control command")


def _response(result: Any) -> tuple[dict[str, Any], int]:
    if isinstance(result, dict) and "bridge_error" in result:
        return (
            {
                "ok": False,
                "error": {"symbol": result["bridge_error"], "message": result["message"]},
                "runtime": runtime_identity(),
            },
            1,
        )
    return {"ok": True, "data": result, "runtime": runtime_identity()}, 0


def _error_response(exc: Exception) -> tuple[dict[str, Any], int]:
    traceback.print_exc(file=sys.stderr)
    code = getattr(exc, "code", None)
    symbol = (
        "conflict"
        if code in {"type_exists", "file_exists", "duplicate_registration"}
        else "provider_unavailable"
        if isinstance(exc, ImportError)
        else "invalid_input"
    )
    return (
        {
            "ok": False,
            "error": {"symbol": symbol, "message": str(exc)},
            "runtime": runtime_identity(),
        },
        1,
    )


def _emit(protocol: Any, payload: dict[str, Any]) -> None:
    protocol.write(json.dumps(payload, ensure_ascii=False, allow_nan=False) + "\n")
    protocol.flush()


def _provider_manifest_module() -> Any:
    """Load the sibling manifest module without importing the API package."""
    path = Path(__file__).with_name("provider_manifest.py")
    spec = importlib.util.spec_from_file_location("_batteryland_provider_manifest", path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Provider manifest module is unavailable: {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        sys.modules.pop(spec.name, None)
        raise
    return module


def _verify_provider_content(provider: Path, commit: str) -> None:
    module = _provider_manifest_module()
    if module.provider_revision() != commit:
        raise RuntimeError("Training provider revision has changed")
    module.verify(provider, use_cache=False)


def serve() -> int:
    """Warm once, then exchange one JSON response per JSON request line."""
    protocol = sys.stdout
    sys.stdout = sys.stderr
    try:
        init = json.loads(sys.stdin.readline())
        provider = Path(init["provider_root"]).resolve()
        runtime = Path(init["runtime_root"]).resolve()
        commit = init["provider_commit"]
        ready: dict[str, Any] = {
            "event": "ready",
            "provider_commit": commit,
            "runtime": runtime_identity(),
        }
        try:
            _prepare_environment(provider, runtime)
            _verify_provider_content(provider, commit)
            importlib.import_module("torch")
            importlib.import_module("core.register.autodiscover").autodiscover_components()
            ready["ok"] = True
        except Exception as exc:
            traceback.print_exc(file=sys.stderr)
            ready["ok"] = False
            ready["error"] = {"symbol": "provider_unavailable", "message": str(exc)}
        _emit(protocol, ready)
        if not ready.get("ok"):
            return 1
        for line in sys.stdin:
            if not line.strip():
                continue
            try:
                result = dispatch(json.loads(line))
                response, _ = _response(result)
            except Exception as exc:
                response, _ = _error_response(exc)
            _emit(protocol, response)
        return 0
    finally:
        sys.stdout = protocol


def main() -> int:
    if "--serve" in sys.argv[1:]:
        try:
            return serve()
        except BrokenPipeError:
            # The parent closed the protocol pipe: it is stopping or restarting this
            # worker. Point stdout at nothing so the interpreter's final flush is quiet.
            os.dup2(os.open(os.devnull, os.O_WRONLY), sys.stdout.fileno())
            return 0
    try:
        request = json.load(sys.stdin)
        with redirect_stdout(sys.stderr):
            result = dispatch(request)
        response, code = _response(result)
    except Exception as exc:
        response, code = _error_response(exc)
    print(json.dumps(response, ensure_ascii=False, allow_nan=False))
    return code


if __name__ == "__main__":
    raise SystemExit(main())

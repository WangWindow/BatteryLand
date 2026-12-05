"""Standalone JSON control bridge; runnable without importing the API package."""

from __future__ import annotations

import base64
import fcntl
import hashlib
import importlib
import json
import os
import subprocess
import sys
import traceback
from contextlib import redirect_stdout
from pathlib import Path
from typing import Any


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


def _prepare_environment(provider: Path, runtime: Path) -> None:
    """Make the project-local runtime the import root for every request."""
    for folder in ["components", "task"]:
        (runtime / folder).mkdir(parents=True, exist_ok=True)
    paths = [str(runtime), str(provider)]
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
    if operation == "inspect":
        return definitions(provider, runtime)
    if operation == "upload":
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
    if operation == "catalog":
        module = importlib.import_module("core.register.catalog")
        if request.get("scope") is not None and request.get("type") is not None:
            return module.get_component_schema(request["scope"], request["type"])
        return module.get_catalog()
    frame_module = importlib.import_module("frame.frame")
    if operation == "validate":
        frame = frame_module.Frame()
        config = request["config"]
        frame.check(config, validate_registry=False)
        importlib.import_module("core.register.autodiscover").autodiscover_components()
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
    if operation == "prepare":
        frame = frame_module.Frame()
        frame.prepare(request["config_path"])
        directory = Path(frame.context.__experiment_path__).resolve()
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


def _verify_provider_revision(provider: Path, commit: str) -> bool:
    try:
        result = subprocess.run(
            ["git", "-C", str(provider), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        )
    except OSError, subprocess.SubprocessError:
        return False
    return result.stdout.strip() == commit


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
            if not _verify_provider_revision(provider, commit):
                raise RuntimeError("Training provider revision has changed")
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
        return serve()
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

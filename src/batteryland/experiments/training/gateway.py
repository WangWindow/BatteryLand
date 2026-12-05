"""Adapt static component operations and independently configured training workers."""

import base64
import fcntl
import hashlib
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
from copy import deepcopy
from pathlib import Path
from typing import cast

import yaml

from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.db.contracts import Record
from batteryland.experiments.scheduler.processes import ProcessSupervisor
from batteryland.experiments.training.constants import requires_checkpoint
from batteryland.experiments.training.materializer import publish_file
from batteryland.experiments.training.paths import experiment_directory, storage_key
from batteryland.experiments.training.plugin_runtime import initialize_runtime, runtime_directory
from batteryland.experiments.training.runtime import TrainingRuntime
from batteryland.experiments.training.split_support import (
    BUILTIN_BATTERY_FACTORY,
    CUSTOM_BATTERY_FACTORY,
    XQ_BATTERY_FACTORY,
    battery_factory,
    configured_dataset,
    is_builtin_split,
)
from batteryland.experiments.training.validation_worker import ValidationWorker

PROVIDER_COMMIT = "12fb1951e015a3ee279b4e61778d2e916e762d35"
_COPIED_PATHS = ("components/", "task/", "utils/", "tools/", "datasets/batteryLife/")
_IMPORTED_PATHS = ("core/", "frame/")
_STATIC_OPERATIONS = frozenset({"inspect", "upload", "update"})
_BATTERYLAND_COMPONENT_PATHS = frozenset(
    {
        "components/datafactory/batterylife_custom.py",
        "components/datafactory/batteryland_xq_raw_root.py",
    }
)


class DeeplatformGateway:
    def __init__(
        self,
        settings: Settings,
        *,
        experiment_root: Path | None = None,
        storage_root: Path | None = None,
    ) -> None:
        self.settings = settings
        self.storage_root = (storage_root or settings.data_dir).resolve()
        self.experiment_root = (experiment_root or self.storage_root / "experiments").resolve()
        self.plugin_root = settings.data_dir.resolve() / "plugins"
        self.runtime = runtime_directory(self.plugin_root, PROVIDER_COMMIT)
        self.supervisor = ProcessSupervisor()
        self.worker = TrainingRuntime(settings.training_python)
        self._component_lock = threading.Lock()
        self._component_snapshot: tuple[str, list[Record]] | None = None
        self._catalog_lock = threading.Lock()
        self._catalog_snapshot: tuple[str, dict[tuple[str, str], Record]] | None = None
        self._config_schema_lock = threading.Lock()
        self._config_schema_snapshot: (
            tuple[tuple[str, str, tuple[tuple[str, str], ...]], Record] | None
        ) = None
        self._runtime_lock = threading.Lock()
        self._runtime_initialized = False
        self._lifecycle_lock = threading.Lock()
        self._validation_worker: ValidationWorker | None = None
        self._started = False
        self._closed = False

    @staticmethod
    def _is_seed_source(path: str) -> bool:
        normalized = path.replace("\\", "/").lstrip("./")
        if any(part.startswith((".", "__pycache__")) for part in normalized.split("/")):
            return False
        if normalized.startswith(_COPIED_PATHS):
            return normalized.endswith((".py", ".json"))
        if normalized.startswith(_IMPORTED_PATHS):
            return normalized.endswith(".py")
        return False

    def identity(self) -> str:
        try:
            result = subprocess.run(
                ["git", "-C", str(self.settings.provider_root), "rev-parse", "HEAD"],
                capture_output=True,
                text=True,
                timeout=5,
                check=True,
            )
            status = subprocess.run(
                [
                    "git",
                    "-C",
                    str(self.settings.provider_root),
                    "status",
                    "--porcelain=v1",
                    "-z",
                    "--untracked-files=all",
                ],
                capture_output=True,
                text=True,
                timeout=5,
                check=True,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise DomainError(
                "provider_unavailable", "Training provider checkout cannot be verified"
            ) from exc
        if result.stdout.strip() != PROVIDER_COMMIT:
            raise DomainError(
                "integration_precondition_failed",
                "Training provider revision or tracked source has changed",
            )
        for entry in status.stdout.split("\0"):
            if not entry:
                continue
            if entry.startswith("?? ") and not self._is_seed_source(entry[3:]):
                continue
            raise DomainError(
                "integration_precondition_failed",
                "Training provider revision or tracked source has changed",
            )
        return PROVIDER_COMMIT

    def environment(self) -> dict[str, str]:
        return {
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONPATH": os.pathsep.join([str(self.runtime), str(self.settings.provider_root)]),
            "XDG_CACHE_HOME": str(self.settings.data_dir / "cache"),
            "MPLCONFIGDIR": str(self.settings.data_dir / "cache/matplotlib"),
            "HF_HOME": str(self.settings.data_dir / "cache/huggingface"),
            "WANDB_DIR": str(self.settings.data_dir / "cache/wandb"),
        }

    def _ensure_runtime(self) -> None:
        if self._runtime_initialized:
            return
        with self._runtime_lock:
            if self._runtime_initialized:
                return
            self.identity()
            initialize_runtime(
                self.settings.provider_root,
                self.runtime,
                PROVIDER_COMMIT,
                legacy_runtime=self.plugin_root,
            )
            self._runtime_initialized = True

    def start(self) -> None:
        """Warm the validation interpreter without delaying backend startup."""
        with self._lifecycle_lock:
            if self._started or self._closed:
                return
            self._started = True

        def warm() -> None:
            try:
                self._ensure_runtime()
                worker = self._validation()
                worker.warm()
                with self._lifecycle_lock:
                    if self._closed:
                        worker.stop()
            except DomainError as exc:
                logging.getLogger(__name__).info(
                    "Validation worker is unavailable: %s", exc.message
                )
            except Exception:
                logging.getLogger(__name__).exception("Validation worker failed to warm")

        threading.Thread(target=warm, daemon=True, name="deeplatform-validation-start").start()

    def close(self) -> None:
        with self._lifecycle_lock:
            self._closed = True
            worker = self._validation_worker
        if worker is not None:
            worker.stop()

    def _validation(self) -> ValidationWorker:
        with self._lifecycle_lock:
            if self._closed:
                raise DomainError("provider_unavailable", "Training environment is stopping")
            if self._validation_worker is None:
                self._validation_worker = ValidationWorker(
                    self.worker.python,
                    Path(__file__).with_name("bridge.py"),
                    provider_root=self.settings.provider_root.resolve(),
                    runtime_root=self.runtime,
                    provider_commit=PROVIDER_COMMIT,
                    environment=lambda: self.worker.environment(self.environment()),
                    expected_runtime=self.worker.identity,
                )
            return self._validation_worker

    def _control(self, operation: str, arguments: Record, *, verify: bool = True) -> object:
        self._ensure_runtime()
        if verify:
            self.identity()
        static = operation in _STATIC_OPERATIONS
        expected_runtime = (
            {
                "executable": sys.executable,
                "prefix": sys.prefix,
                "python_version": sys.version.split()[0],
            }
            if static
            else self.worker.identity()
        )
        request = {
            "schema_version": 1,
            "operation": operation,
            "provider_root": str(self.settings.provider_root.resolve()),
            "runtime_root": str(self.runtime),
        } | arguments
        try:
            result = subprocess.run(
                [expected_runtime["executable"], str(Path(__file__).with_name("bridge.py"))],
                input=json.dumps(request, allow_nan=False),
                text=True,
                capture_output=True,
                timeout=120,
                env=(
                    os.environ | self.environment()
                    if static
                    else self.worker.environment(self.environment())
                ),
            )
            response = json.loads(result.stdout)
        except subprocess.TimeoutExpired as exc:
            symbol = (
                "needs_reconciliation"
                if operation in {"prepare", "upload"}
                else "provider_unavailable"
            )
            raise DomainError(symbol, "Training control operation timed out") from exc
        except (OSError, ValueError) as exc:
            raise DomainError(
                "provider_unavailable", "Training control response was unavailable"
            ) from exc
        if not isinstance(response, dict) or response.get("runtime") != expected_runtime:
            raise DomainError(
                "needs_reconciliation"
                if operation in {"prepare", "upload"}
                else "provider_unavailable",
                "Worker environment does not match the selected environment",
            )
        if not response.get("ok"):
            error = response.get("error", {})
            raise DomainError(
                error.get("symbol", "provider_unavailable"),
                error.get("message", "Training control failed"),
            )
        data = response["data"]
        if operation == "prepare" and (
            not isinstance(data, dict) or data.get("runtime") != expected_runtime
        ):
            raise DomainError(
                "needs_reconciliation",
                "Prepared environment does not match the selected environment",
            )
        return data

    def _component_fingerprint(self) -> str:
        digest = hashlib.sha256()
        try:
            digest.update(PROVIDER_COMMIT.encode() + b"\0")
            digest.update(os.fsencode(self.runtime) + b"\0")
            for folder in ("components", "task"):
                for path in sorted((self.runtime / folder).rglob("*.py")):
                    digest.update(os.fsencode(path.relative_to(self.runtime)) + b"\0")
                    digest.update(hashlib.sha256(path.read_bytes()).digest())
        except OSError as exc:
            raise DomainError("provider_unavailable", "Component sources cannot be read") from exc
        return digest.hexdigest()

    @staticmethod
    def _catalog_index(value: object) -> dict[tuple[str, str], Record]:
        if not isinstance(value, dict) or not isinstance(value.get("scopes"), list):
            raise DomainError("provider_unavailable", "Provider catalog response is invalid")
        index: dict[tuple[str, str], Record] = {}
        for scope in value["scopes"]:
            if (
                not isinstance(scope, dict)
                or not isinstance(scope.get("scope"), str)
                or not isinstance(scope.get("types"), list)
            ):
                raise DomainError("provider_unavailable", "Provider catalog response is invalid")
            for schema in scope["types"]:
                if not isinstance(schema, dict) or not isinstance(schema.get("type"), str):
                    raise DomainError(
                        "provider_unavailable", "Provider catalog response is invalid"
                    )
                index[(scope["scope"].casefold(), schema["type"].casefold())] = cast(Record, schema)
        return index

    def _catalog(self) -> dict[tuple[str, str], Record]:
        self._ensure_runtime()
        self.identity()
        fingerprint = self._component_fingerprint()
        with self._component_lock:
            cached = self._catalog_snapshot
            if cached is not None and cached[0] == fingerprint:
                return deepcopy(cached[1])
        # Build single-flight without blocking static component listings or uploads.
        with self._catalog_lock:
            for _ in range(2):
                fingerprint = self._component_fingerprint()
                with self._component_lock:
                    cached = self._catalog_snapshot
                    if cached is not None and cached[0] == fingerprint:
                        return deepcopy(cached[1])
                index = self._catalog_index(self._control("catalog", {}, verify=False))
                if self._component_fingerprint() != fingerprint:
                    continue
                with self._component_lock:
                    if self._component_fingerprint() != fingerprint:
                        continue
                    self._catalog_snapshot = (fingerprint, index)
                    return deepcopy(index)
        raise DomainError(
            "needs_reconciliation", "Component sources changed while catalog was built"
        )

    @staticmethod
    def _config_schema_key(
        commit: str, fingerprint: str, runtime: dict[str, str]
    ) -> tuple[str, str, tuple[tuple[str, str], ...]]:
        return (commit, fingerprint, tuple(sorted(runtime.items())))

    def config_schema(self) -> Record:
        """Generate the provider configuration JSON Schema in the warm runtime.

        The schema is generated from the runtime's registered components, so it
        includes uploaded components.  It is cached per provider commit and
        training runtime, and invalidated whenever an uploaded source changes.
        """
        self._ensure_runtime()
        commit = self.identity()
        expected_runtime = self.worker.identity()
        key = self._config_schema_key(commit, self._component_fingerprint(), expected_runtime)
        with self._config_schema_lock:
            cached = self._config_schema_snapshot
            if cached is not None and cached[0] == key:
                return deepcopy(cached[1])
        request = {
            "schema_version": 1,
            "operation": "config_schema",
            "provider_root": str(self.settings.provider_root.resolve()),
            "runtime_root": str(self.runtime),
        }
        response = self._validation().request(request, provider_commit=commit)
        if not isinstance(response, dict) or response.get("runtime") != expected_runtime:
            raise DomainError(
                "provider_unavailable",
                "Worker environment does not match the selected environment",
            )
        if not response.get("ok"):
            error = response.get("error", {})
            raise DomainError(
                error.get("symbol", "provider_unavailable"),
                error.get("message", "Training control failed"),
            )
        data = response["data"]
        if not isinstance(data, dict) or data.get("$schema") != (
            "http://json-schema.org/draft-07/schema#"
        ):
            raise DomainError("provider_unavailable", "Provider configuration schema is invalid")
        with self._config_schema_lock:
            self._config_schema_snapshot = (key, data)
        return deepcopy(data)

    def tasks(self) -> list[Record]:
        """Return the constructor schema of every registered task component."""
        catalog = self._catalog()
        return [
            deepcopy(value)
            for (scope, _type), value in sorted(catalog.items(), key=lambda item: item[0][1])
            if scope == "task"
        ]

    def components(self, scope: str | None = None) -> list[Record]:
        with self._component_lock:
            self._ensure_runtime()
            self.identity()
            fingerprint = self._component_fingerprint()
            if self._component_snapshot is None or self._component_snapshot[0] != fingerprint:
                values = cast(list[Record], self._control("inspect", {}, verify=False))
                self._component_snapshot = (fingerprint, values)
            result = deepcopy(self._component_snapshot[1])
        return [
            item | {"provider_commit": PROVIDER_COMMIT, "origin": self._origin(item)}
            for item in result
            if scope is None or item["scope"] == scope.lower()
        ]

    @staticmethod
    def _origin(value: Record) -> str:
        path = str(value.get("path", "")).replace("\\", "/").lstrip("./")
        if "uploaded" in Path(path).parts:
            return "uploaded"
        if path in _BATTERYLAND_COMPONENT_PATHS:
            return "batteryland"
        return "provider"

    def update(self, scope: str, name: str, filename: str, content: bytes) -> Record:
        """Validate and atomically replace an uploaded component source."""
        with self._component_lock:
            result = cast(
                Record,
                self._control(
                    "update",
                    {
                        "scope": scope,
                        "type": name,
                        "filename": filename,
                        "content": base64.b64encode(content).decode(),
                        "limit": self.settings.component_limit,
                    },
                ),
            )
            self._component_snapshot = None
            self._catalog_snapshot = None
            self._config_schema_snapshot = None
        self._restart_validation()
        return result

    def delete_uploaded(self, relative_path: str) -> None:
        """Remove an uploaded component source from the runtime."""
        self._ensure_runtime()
        self.identity()
        target = self._uploaded_source(relative_path)
        with self._component_lock:
            if target.exists() or target.is_symlink():
                lock_fd = os.open(
                    self.runtime / ".registry.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600
                )
                with os.fdopen(lock_fd, "rb") as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX)
                    target.unlink(missing_ok=True)
            self._component_snapshot = None
            self._catalog_snapshot = None
            self._config_schema_snapshot = None
        self._restart_validation()

    def _uploaded_source(self, relative_path: str) -> Path:
        relative = Path(relative_path)
        if relative.is_absolute() or ".." in relative.parts or relative.suffix != ".py":
            raise DomainError("invalid_input", "Uploaded component source path is not safe")
        target = self.runtime / relative
        if target.is_symlink():
            raise DomainError("conflict", "Uploaded component source is a symbolic link")
        root = (self.runtime / "components/uploaded").resolve()
        if not target.resolve().is_relative_to(root):
            raise DomainError("invalid_input", "Uploaded component source is not managed")
        return target

    def _restart_validation(self) -> None:
        with self._lifecycle_lock:
            worker = self._validation_worker
        if worker is not None:
            worker.restart()

    def schema(self, scope: str, name: str) -> Record:
        value = self._catalog().get((scope.casefold(), name.casefold()))
        if value is None:
            raise DomainError("not_found", "Component not found")
        return value

    def upload(self, scope: str, filename: str, content: bytes) -> Record:
        with self._component_lock:
            result = cast(
                Record,
                self._control(
                    "upload",
                    {
                        "scope": scope,
                        "filename": filename,
                        "content": base64.b64encode(content).decode(),
                        "limit": self.settings.component_limit,
                    },
                ),
            )
            self._component_snapshot = None
            self._catalog_snapshot = None
            self._config_schema_snapshot = None
        self._restart_validation()
        return result

    def validate_structure(self, config: Record) -> Record:
        """Ask the warm provider worker to check a complete user configuration."""
        self._ensure_runtime()
        commit = self.identity()
        expected_runtime = self.worker.identity()
        request = {
            "schema_version": 1,
            "operation": "validate",
            "provider_root": str(self.settings.provider_root.resolve()),
            "runtime_root": str(self.runtime),
            "config": config,
        }
        response = self._validation().request(request, provider_commit=commit)
        if not isinstance(response, dict) or response.get("runtime") != expected_runtime:
            raise DomainError(
                "provider_unavailable",
                "Worker environment does not match the selected environment",
            )
        if not response.get("ok"):
            error = response.get("error", {})
            raise DomainError(
                error.get("symbol", "provider_unavailable"),
                error.get("message", "Training control failed"),
            )
        return cast(Record, response["data"])

    def inspect_checkpoint(self, weights_path: Path) -> Record:
        """Load weights in the training interpreter and describe their tensors."""
        self._ensure_runtime()
        self.identity()
        return cast(
            Record,
            self._control("inspect_checkpoint", {"weights_path": str(weights_path)}),
        )

    def check_checkpoint(self, config: Record, weights_path: Path) -> Record:
        """Compare the configured model structure with a weights bundle."""
        self._ensure_runtime()
        commit = self.identity()
        expected_runtime = self.worker.identity()
        request = {
            "schema_version": 1,
            "operation": "check_checkpoint",
            "provider_root": str(self.settings.provider_root.resolve()),
            "runtime_root": str(self.runtime),
            "config": config,
            "weights_path": str(weights_path),
        }
        response = self._validation().request(request, provider_commit=commit)
        if not isinstance(response, dict) or response.get("runtime") != expected_runtime:
            raise DomainError(
                "provider_unavailable",
                "Worker environment does not match the selected environment",
            )
        if not response.get("ok"):
            error = response.get("error", {})
            raise DomainError(
                error.get("symbol", "provider_unavailable"),
                error.get("message", "Training control failed"),
            )
        return cast(Record, response["data"])

    def write_pretrain(self, source: Path, target: Path) -> Record:
        """Convert a PyTorch state dict to safetensors in the training interpreter."""
        self._ensure_runtime()
        self.identity()
        return cast(
            Record,
            self._control(
                "write_pretrain",
                {"source": str(source), "target": str(target)},
            ),
        )

    def _preflight_checkpoint(
        self, config: Record, resources: Record, expected_experiment_id: str | None
    ) -> None:
        checkpoint = resources.get("checkpoint")
        if not requires_checkpoint(config):
            if checkpoint is not None:
                raise DomainError(
                    "integration_precondition_failed",
                    "A checkpoint was staged for a task that does not read one",
                )
            return
        if not isinstance(checkpoint, dict) or not isinstance(checkpoint.get("bundle_id"), str):
            raise DomainError(
                "integration_precondition_failed", "Checkpoint inputs were not materialized"
            )
        if expected_experiment_id is None:
            raise DomainError(
                "integration_precondition_failed", "Checkpoint inputs have no experiment"
            )
        expected = (
            experiment_directory(self.experiment_root, expected_experiment_id)
            / "inputs"
            / "pretrain"
        )
        declared = config.get("mate", {}).get("pretrain_path")
        if declared != str(expected) or expected.is_symlink() or not expected.is_dir():
            raise DomainError(
                "integration_precondition_failed",
                "Execution config does not reference its managed checkpoint directory",
            )
        files = checkpoint.get("files")
        if not isinstance(files, list) or not files:
            raise DomainError(
                "integration_precondition_failed", "Checkpoint file identities are missing"
            )
        roles = set()
        for item in files:
            if not isinstance(item, dict):
                raise DomainError(
                    "integration_precondition_failed", "Checkpoint file identities are invalid"
                )
            role, name, checksum, size = (
                item.get("role"),
                item.get("name"),
                item.get("sha256"),
                item.get("size"),
            )
            if (
                not isinstance(role, str)
                or not isinstance(name, str)
                or Path(name).name != name
                or not isinstance(checksum, str)
                or type(size) is not int
                or size < 0
            ):
                raise DomainError(
                    "integration_precondition_failed", "Checkpoint file identities are invalid"
                )
            path = expected / name
            if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
                raise DomainError(
                    "integration_precondition_failed", "A staged checkpoint file is missing"
                )
            with path.open("rb") as content:
                if hashlib.file_digest(content, "sha256").hexdigest() != checksum:
                    raise DomainError(
                        "integration_precondition_failed",
                        "A staged checkpoint file differs from its identity",
                    )
            roles.add(role)
        if "weights" not in roles or not (expected / "model.safetensors").is_file():
            raise DomainError(
                "integration_precondition_failed", "Checkpoint weights are not usable by the task"
            )

    def _preflight(
        self,
        config: Record,
        resources: Record,
        *,
        expected_split_path: Path | None = None,
        expected_experiment_id: str | None = None,
    ) -> None:
        mate = config.get("mate")
        device = mate.get("device") if isinstance(mate, dict) else None
        if not isinstance(device, str) or not re.fullmatch(r"cpu|cuda:\d+", device):
            raise DomainError("unsupported_device", "An explicit cpu or cuda:N device is required")
        if resources.get("kind", "train") != "train":
            raise DomainError(
                "unsupported_capability",
                "Dedicated evaluation and transfer tasks are not yet declared by this provider",
            )
        self._preflight_checkpoint(config, resources, expected_experiment_id)
        factory = battery_factory(config)
        selected = resources.get("splits", {}).get("split")
        if factory is None:
            if not selected:
                return
            reference = selected.get("provider_split")
            if not isinstance(reference, dict) or not is_builtin_split(self.runtime, reference):
                raise DomainError(
                    "unsupported_capability",
                    "Custom BatteryLife splits require BatteryLandBatteryLifeDatasetFactory",
                )
            return
        if not selected:
            raise DomainError(
                "integration_precondition_failed",
                "Register and bind a dataset split before execution",
            )
        reference = selected.get("provider_split")
        if not isinstance(reference, dict):
            raise DomainError("invalid_input", "Split resource has no provider split")

        builtin = is_builtin_split(self.runtime, reference)
        parameters = factory.get("params", {})
        if not isinstance(parameters, dict):
            raise DomainError("invalid_input", "Factory params must be an object")
        if configured_dataset(config, factory) != reference.get("dataset"):
            raise DomainError("invalid_input", "Config dataset must match the split dataset")
        factory_type = str(factory.get("type", "")).casefold()
        if factory_type == BUILTIN_BATTERY_FACTORY and not builtin:
            raise DomainError(
                "unsupported_capability",
                "Custom splits require BatteryLandBatteryLifeDatasetFactory",
            )
        if factory_type == XQ_BATTERY_FACTORY:
            if not builtin:
                raise DomainError(
                    "unsupported_capability",
                    "BatteryLifeXQDateset does not yet support BatteryLand custom splits; "
                    "select a provider built-in split instead",
                )
            if parameters.get("split_file") is not None:
                raise DomainError(
                    "invalid_input", "BatteryLifeXQDateset does not support split_file"
                )
        if factory_type == CUSTOM_BATTERY_FACTORY:
            split_file = parameters.get("split_file")
            if expected_split_path is None:
                if split_file is not None:
                    raise DomainError(
                        "invalid_input", "split_file is managed by the training service"
                    )
            else:
                expected = expected_split_path
                managed_experiment = (
                    experiment_directory(self.experiment_root, expected_experiment_id)
                    if expected_experiment_id
                    else None
                )
                if (
                    split_file != str(expected)
                    or expected.is_symlink()
                    or managed_experiment is None
                    or expected != managed_experiment / "inputs" / "split.json"
                    or not expected.resolve().is_relative_to(managed_experiment)
                ):
                    raise DomainError(
                        "integration_precondition_failed",
                        "Execution config does not reference its managed split file",
                    )
                try:
                    readable = (
                        expected.is_file()
                        and not (expected.stat().st_mode & 0o222)
                        and json.loads(expected.read_text(encoding="utf-8")) == reference
                    )
                except OSError, ValueError:
                    readable = False
                if not readable:
                    raise DomainError(
                        "integration_precondition_failed",
                        "Managed split file is missing, writable or differs from the validated split",
                    )
        if any(not reference.get(group) for group in ("train", "val", "test")):
            raise DomainError(
                "invalid_input",
                "BatteryLife training requires nonempty train, val and test groups",
            )

        expected_pool = (
            experiment_directory(self.experiment_root, expected_experiment_id) / "data-pool"
            if expected_experiment_id
            else None
        )
        try:
            data_pool = Path(selected["data_pool"]).resolve(strict=True)
        except (KeyError, OSError, TypeError) as exc:
            raise DomainError(
                "integration_precondition_failed",
                "The per-experiment training data pool is unavailable",
            ) from exc
        if (
            expected_pool is None
            or data_pool != expected_pool
            or Path(selected["data_pool"]).is_symlink()
            or not data_pool.is_dir()
        ):
            raise DomainError(
                "integration_precondition_failed", "Training data pool is outside its managed root"
            )

        members = selected.get("batteries")
        if not isinstance(members, list) or not members:
            raise DomainError("integration_precondition_failed", "Training split has no file map")
        seen_names: set[str] = set()
        for member in members:
            name = member.get("file_name")
            source_path = member.get("source_path")
            if not isinstance(name, str) or name in seen_names or not isinstance(source_path, str):
                raise DomainError(
                    "integration_precondition_failed", "Training split file map is invalid"
                )
            seen_names.add(name)
            link = data_pool / name
            try:
                target = link.resolve(strict=True)
                expected_source = Path(source_path).resolve(strict=True)
            except OSError as exc:
                raise DomainError(
                    "integration_precondition_failed", "A staged battery file is missing"
                ) from exc
            if not link.is_symlink() or target != expected_source or not target.is_file():
                raise DomainError(
                    "integration_precondition_failed",
                    "A staged battery file differs from its source",
                )

    def _materialize_xq_raw(self, experiment_root: Path, selected: Record) -> Path:
        """Stage the selected split as the two-level pool BatteryLifeXQDateset globs."""
        raw_root = experiment_root / "workspace" / "xq-raw"
        cells = raw_root / "cells"
        cells.mkdir(parents=True, exist_ok=True)
        if raw_root.is_symlink() or cells.is_symlink():
            raise DomainError(
                "integration_precondition_failed", "BatteryLifeXQDateset raw pool is unsafe"
            )
        members = selected.get("batteries")
        if not isinstance(members, list) or not members:
            raise DomainError("integration_precondition_failed", "Training split has no file map")
        for member in members:
            name = member.get("file_name")
            source_path = member.get("source_path")
            if (
                not isinstance(name, str)
                or Path(name).name != name
                or not isinstance(source_path, str)
            ):
                raise DomainError(
                    "integration_precondition_failed", "Training split file map is invalid"
                )
            try:
                source = Path(source_path).resolve(strict=True)
            except OSError as exc:
                raise DomainError(
                    "integration_precondition_failed", "A staged battery file is missing"
                ) from exc
            link = cells / name
            if link.is_symlink():
                if link.resolve() != source:
                    raise DomainError(
                        "integration_precondition_failed",
                        "A staged BatteryLifeXQDateset file differs from its source",
                    )
            elif link.exists():
                raise DomainError(
                    "integration_precondition_failed",
                    "BatteryLifeXQDateset raw pool member is unsafe",
                )
            else:
                link.symlink_to(source)
        return raw_root

    def prepare(self, materialized: Record) -> Record:
        self._ensure_runtime()
        snapshot = materialized["snapshot"]
        if self.identity() != snapshot["provider_commit"]:
            raise DomainError(
                "integration_precondition_failed", "Provider changed after submission"
            )
        split_info = materialized.get("splits", {}).get("split")
        selected_factory = battery_factory(snapshot["native_config"])
        local_adapter = (
            selected_factory is not None
            and str(selected_factory.get("type", "")).casefold() == CUSTOM_BATTERY_FACTORY
        )
        if local_adapter and not split_info:
            raise DomainError(
                "integration_precondition_failed", "BatteryLand training split was not materialized"
            )
        self._preflight(
            snapshot["native_config"],
            snapshot["resources"],
            expected_split_path=Path(split_info["path"]) if local_adapter else None,
            expected_experiment_id=materialized["experiment_id"],
        )
        current = {(item["scope"], item["type"]): item["source_hash"] for item in self.components()}
        for item in snapshot["components"]:
            if current.get((item["scope"], item["type"])) != item["source_hash"]:
                raise DomainError(
                    "integration_precondition_failed", "Component source changed after submission"
                )
        config = deepcopy(snapshot["native_config"])
        config["mate"]["experiment"] = materialized["experiment_id"]
        experiment_root = experiment_directory(self.experiment_root, materialized["experiment_id"])
        config["mate"]["experiment_root"] = str(experiment_root / "runs")
        resources = snapshot.get("resources")
        checkpoint_info = resources.get("checkpoint") if isinstance(resources, dict) else None
        splits = resources.get("splits") if isinstance(resources, dict) else None
        selected: Record = splits.get("split", {}) if isinstance(splits, dict) else {}
        if not isinstance(selected, dict):
            selected = {}
        xq_raw_root: Path | None = None
        factories = config.get("datafactory", [])
        for factory in factories if isinstance(factories, list) else [factories]:
            if not isinstance(factory, dict) or str(factory.get("type", "")).casefold() not in {
                BUILTIN_BATTERY_FACTORY,
                CUSTOM_BATTERY_FACTORY,
                XQ_BATTERY_FACTORY,
            }:
                continue
            workspace = experiment_root / "workspace"
            for folder in ["Life labels", "seen_unseen_labels"]:
                (workspace / folder).mkdir(parents=True, exist_ok=True)
                for path in (self.runtime / "datasets/batteryLife" / folder).glob("*.json"):
                    target = workspace / folder / path.name
                    if not target.exists():
                        shutil.copyfile(path, target)
            parameters = factory.setdefault("params", {})
            parameters["root_path"] = str(workspace)
            if str(factory.get("type", "")).casefold() == XQ_BATTERY_FACTORY:
                cache = (self.settings.data_dir / "cache" / "xq").resolve()
                cache.mkdir(parents=True, exist_ok=True)
                parameters["cache_dir"] = str(cache)
                xq_raw_root = self._materialize_xq_raw(experiment_root, selected)
        path = Path(materialized["config_path"]).with_name("provider-input.yaml")
        publish_file(path, yaml.safe_dump(config, allow_unicode=True, sort_keys=False).encode())
        prepared = cast(
            Record,
            self._control(
                "prepare",
                {"config_path": str(path), "experiment_id": materialized["experiment_id"]},
            ),
        )
        directory = Path(prepared["directory"]).resolve()
        if not directory.is_relative_to(experiment_root):
            raise DomainError(
                "needs_reconciliation", "Provider output directory is outside the managed root"
            )
        source_aliases = selected.get("source_roots")
        if not isinstance(source_aliases, list) or not source_aliases:
            raise DomainError(
                "integration_precondition_failed", "Training split has no configured data source"
            )
        allowed_source_roots = []
        for alias in source_aliases:
            root = self.settings.source_roots.get(alias) if isinstance(alias, str) else None
            if root is None:
                raise DomainError(
                    "integration_precondition_failed", "Training split source is not configured"
                )
            allowed_source_roots.append(str(root.resolve()))
        return prepared | {
            "intent_id": materialized["intent_id"],
            "input_manifest_sha256": materialized["input_manifest_sha256"],
            "provider_config_sha256": prepared["config_sha256"],
            "directory_ref": storage_key(self.storage_root, directory),
            "requested_device": config["mate"]["device"],
            "provider_commit": PROVIDER_COMMIT,
            "data_source_root": selected["data_pool"],
            "allowed_source_roots": allowed_source_roots,
            "xq_raw_root": str(xq_raw_root) if xq_raw_root is not None else None,
            "checkpoint": checkpoint_info,
        }

    def spawn(self, prepared: Record) -> Record:
        if self.identity() != prepared["provider_commit"]:
            raise DomainError(
                "integration_precondition_failed", "Provider changed after preparation"
            )
        if prepared.get("runtime") != self.worker.identity():
            raise DomainError(
                "integration_precondition_failed",
                "Training environment changed after preparation",
            )
        directory = Path(prepared["directory"])
        environment = self.worker.environment(self.environment())
        environment.pop("BATTERYLAND_ALLOWED_SOURCE_ROOTS", None)
        if prepared.get("data_source_root"):
            environment["BATTERYLAND_DATA_ROOT"] = prepared["data_source_root"]
            allowed_source_roots = prepared.get("allowed_source_roots")
            if not isinstance(allowed_source_roots, list) or not all(
                isinstance(root, str) for root in allowed_source_roots
            ):
                raise DomainError(
                    "integration_precondition_failed", "Training data source allowlist is invalid"
                )
            environment["BATTERYLAND_ALLOWED_SOURCE_ROOTS"] = json.dumps(allowed_source_roots)
        if prepared.get("xq_raw_root"):
            xq_root = Path(str(prepared["xq_raw_root"])).resolve()
            if (
                not xq_root.is_relative_to(self.experiment_root)
                or xq_root.is_symlink()
                or not xq_root.is_dir()
            ):
                raise DomainError(
                    "integration_precondition_failed",
                    "BatteryLifeXQDateset raw pool is outside its managed root",
                )
            environment["BATTERYLAND_XQ_RAW_ROOT"] = str(xq_root)
        receipt = self.supervisor.start(
            [
                str(self.worker.python),
                "-u",
                str(self.settings.provider_root.resolve() / "main.py"),
                "--experiment-dir",
                str(directory),
            ],
            directory,
            prepared["experiment_id"],
            cwd=self.runtime,
            environment=environment,
        )
        return receipt | {
            "intent_id": prepared["intent_id"],
            "input_manifest_sha256": prepared["input_manifest_sha256"],
            "provider_config_sha256": prepared["provider_config_sha256"],
            "directory_ref": prepared["directory_ref"],
            "requested_device": prepared["requested_device"],
            "effective_device": None,
            "provider_commit": PROVIDER_COMMIT,
            "runtime": prepared["runtime"],
            "checkpoint": prepared.get("checkpoint"),
        }

    def observe(self, receipt: Record) -> Record:
        return self.supervisor.observe(receipt)

    def signal(self, receipt: Record, stage: str) -> Record:
        return self.supervisor.signal(receipt, stage)

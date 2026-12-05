"""Thin facade over the pinned DeepPlatform provider integration.

Each responsibility lives in :mod:`batteryland.experiments.training.provider`:
identity verification, runtime seeds, the control channel, the component
catalog, warm validation and execution preparation.  This class only wires them
together and keeps the public surface used by routes, runs, the scheduler and
the doctor.
"""

import logging
import os
import threading
from pathlib import Path

from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.db.contracts import Record
from batteryland.experiments.scheduler.processes import ProcessSupervisor
from batteryland.experiments.training.provider.catalog import ComponentCatalog
from batteryland.experiments.training.provider.control import ControlChannel
from batteryland.experiments.training.provider.execution import ExecutionCoordinator
from batteryland.experiments.training.provider.identity import PROVIDER_COMMIT, verify_identity
from batteryland.experiments.training.provider.seeds import RuntimeSeeder, runtime_directory
from batteryland.experiments.training.provider.validation import ProviderValidation
from batteryland.experiments.training.runtime import TrainingRuntime
from batteryland.experiments.training.validation_worker import ValidationWorker

_BRIDGE = Path(__file__).with_name("bridge.py")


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
        self._lifecycle_lock = threading.Lock()
        self._validation_worker: ValidationWorker | None = None
        self._started = False
        self._closed = False

        self._seeder = RuntimeSeeder(
            provider_root=settings.provider_root,
            runtime=self.runtime,
            provider_commit=PROVIDER_COMMIT,
            plugins_root=self.plugin_root,
            identity=lambda: self.identity(),
        )
        self._control_channel = ControlChannel(
            settings,
            runtime_root=self.runtime,
            bridge_path=_BRIDGE,
            worker=self.worker,
            environment=lambda: self.environment(),
            ensure_runtime=lambda: self._ensure_runtime(),
            identity=lambda: self.identity(),
        )
        self._catalog = ComponentCatalog(
            runtime_root=self.runtime,
            provider_commit=PROVIDER_COMMIT,
            component_limit=settings.component_limit,
            control=lambda operation, arguments, *, verify=True: self._control(
                operation, arguments, verify=verify
            ),
            identity=lambda: self.identity(),
            ensure_runtime=lambda: self._ensure_runtime(),
            restart_validation=lambda: self._restart_validation(),
            invalidate_config_schema=lambda: self._validation_api.invalidate(),
        )
        self._validation_api = ProviderValidation(
            settings,
            runtime_root=self.runtime,
            provider_commit=PROVIDER_COMMIT,
            worker=self.worker,
            control=lambda operation, arguments, *, verify=True: self._control(
                operation, arguments, verify=verify
            ),
            identity=lambda: self.identity(),
            ensure_runtime=lambda: self._ensure_runtime(),
            component_fingerprint=self._catalog.fingerprint,
            validation_worker=lambda: self._validation(),
        )
        self._execution = ExecutionCoordinator(
            settings,
            storage_root=self.storage_root,
            experiment_root=self.experiment_root,
            runtime_root=self.runtime,
            provider_commit=PROVIDER_COMMIT,
            worker=self.worker,
            supervisor=self.supervisor,
            control=lambda operation, arguments, *, verify=True: self._control(
                operation, arguments, verify=verify
            ),
            identity=lambda: self.identity(),
            ensure_runtime=lambda: self._ensure_runtime(),
            components=lambda: self.components(),
            environment=lambda: self.environment(),
        )

    def identity(self) -> str:
        """Verify the provider by content and return its pinned revision id."""
        return verify_identity(self.settings.provider_root)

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
        self._seeder.ensure()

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
                    _BRIDGE,
                    provider_root=self.settings.provider_root.resolve(),
                    runtime_root=self.runtime,
                    provider_commit=PROVIDER_COMMIT,
                    environment=lambda: self.worker.environment(self.environment()),
                    expected_runtime=self.worker.identity,
                )
            return self._validation_worker

    def _control(self, operation: str, arguments: Record, *, verify: bool = True) -> object:
        return self._control_channel.run(operation, arguments, verify=verify)

    def _restart_validation(self) -> None:
        with self._lifecycle_lock:
            worker = self._validation_worker
        if worker is not None:
            worker.restart()

    def config_schema(self) -> Record:
        return self._validation_api.config_schema()

    def tasks(self) -> list[Record]:
        return self._catalog.tasks()

    def components(self, scope: str | None = None) -> list[Record]:
        return self._catalog.components(scope)

    def update(self, scope: str, name: str, filename: str, content: bytes) -> Record:
        return self._catalog.update(scope, name, filename, content)

    def delete_uploaded(self, relative_path: str) -> None:
        self._catalog.delete_uploaded(relative_path)

    def schema(self, scope: str, name: str) -> Record:
        return self._catalog.schema(scope, name)

    def upload(self, scope: str, filename: str, content: bytes) -> Record:
        return self._catalog.upload(scope, filename, content)

    def validate_structure(self, config: Record) -> Record:
        return self._validation_api.validate_structure(config)

    def inspect_checkpoint(self, weights_path: Path) -> Record:
        return self._validation_api.inspect_checkpoint(weights_path)

    def check_checkpoint(self, config: Record, weights_path: Path) -> Record:
        return self._validation_api.check_checkpoint(config, weights_path)

    def write_pretrain(self, source: Path, target: Path) -> Record:
        return self._validation_api.write_pretrain(source, target)

    def prepare(self, materialized: Record) -> Record:
        return self._execution.prepare(materialized)

    def spawn(self, prepared: Record) -> Record:
        return self._execution.spawn(prepared)

    def observe(self, receipt: Record) -> Record:
        return self._execution.observe(receipt)

    def signal(self, receipt: Record, stage: str) -> Record:
        return self._execution.signal(receipt, stage)

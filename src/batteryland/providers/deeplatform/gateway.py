"""DeepPlatform's training-provider plugin behind the backend contract.

Each responsibility lives in the ``runtime``, ``validation`` and ``execution``
subpackages of :mod:`batteryland.providers.deeplatform`: identity verification,
runtime seeds, the control channel, the component catalog, warm validation and
execution preparation.  This class wires them together and implements
:class:`batteryland.providers.interface.TrainingProvider` on top of the pinned
DeepPlatform integration.
"""

import logging
import os
import threading
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path

from batteryland.app.config import Settings
from batteryland.common.errors import DomainError
from batteryland.common.processes import ProcessSupervisor
from batteryland.common.training_runtime import TrainingRuntime
from batteryland.common.types import Record
from batteryland.providers.deeplatform import constants
from batteryland.providers.deeplatform.data_formats import DeeplatformDataFormats
from batteryland.providers.deeplatform.execution.coordinator import ExecutionCoordinator
from batteryland.providers.deeplatform.features.models import DeeplatformModelFeatures
from batteryland.providers.deeplatform.federated.support import (
    federated_support as build_federated_support,
)
from batteryland.providers.deeplatform.provider_manifest import provider_revision
from batteryland.providers.deeplatform.runtime.catalog import ComponentCatalog
from batteryland.providers.deeplatform.runtime.identity import (
    PROVIDER_COMMIT,
    verify_identity,
)
from batteryland.providers.deeplatform.runtime.seeds import RuntimeSeeder
from batteryland.providers.deeplatform.validation import policy
from batteryland.providers.deeplatform.validation.control import ControlChannel
from batteryland.providers.deeplatform.validation.provider_validation import ProviderValidation
from batteryland.providers.deeplatform.validation_worker import ValidationWorker
from batteryland.providers.federated import FederatedServer, FederatedSupport
from batteryland.providers.records import (
    Decision,
    PreparedRun,
    ProcessReceipt,
    ProviderFacts,
    TaskDescriptor,
)
from batteryland.storage.pruning import RUNTIME_REVISIONS, execute
from batteryland.storage.roots import StorageRoots

_BRIDGE = Path(__file__).with_name("bridge.py")
_EXPORT_SCRIPT = Path(__file__).resolve().parent / "export" / "worker.py"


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
        self.roots = StorageRoots(self.storage_root, experiment_root)
        self.experiment_root = (experiment_root or self.roots.experiments).resolve()
        self.plugin_root = self.roots.training_plugins
        self._runtime = self.roots.plugin_runtime(PROVIDER_COMMIT)
        self.supervisor = ProcessSupervisor()
        self.worker = TrainingRuntime(settings.training_python)
        self._lifecycle_lock = threading.Lock()
        self._validation_worker: ValidationWorker | None = None
        self._started = False
        self._closed = False
        self._runtime_ready = False
        self._startup_notes: list[str] = []
        self._federated_server: Callable[[], FederatedServer | None] = lambda: None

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
        self._data_formats = DeeplatformDataFormats(settings.provider_root)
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
            federated_server=lambda: self._federated_server(),
        )
        self._model_features = DeeplatformModelFeatures(settings.training_python)

    # ---- identity and policy ----

    @property
    def runtime(self) -> Path:
        """The revision-scoped DeepPlatform runtime directory."""
        return self._runtime

    def revision(self) -> str:
        """The pinned revision id used in validation receipts."""
        return provider_revision()

    def facts(self) -> ProviderFacts:
        return ProviderFacts(
            name="deeplatform",
            revision=self.revision(),
            notes=tuple(self._startup_notes),
        )

    def identity(self) -> str:
        """Verify the provider by content and return its pinned revision id."""
        return verify_identity(self.settings.provider_root)

    def normalize_config(self, config: Record) -> Record:
        return policy.normalize_config(config)

    def task_descriptor(self, task_type: str | None) -> TaskDescriptor:
        return constants.task_kind(task_type)

    def task_for(self, config: Record) -> TaskDescriptor:
        return constants.kind_for_config(config)

    def managed_split_factories(self) -> frozenset[str]:
        return policy.MANAGED_SPLIT_FACTORIES

    def evaluate(self, config: Record, split: Record) -> Decision:
        decision = policy.evaluate(
            config,
            split,
            policy.SplitFacts(builtin=policy.is_builtin_split(self.runtime, split)),
        )
        return Decision(supported=decision.supported, limitations=decision.limitations)

    def structure_config(self, config: Record) -> Record:
        return constants.with_pretrain_placeholder(config)

    def bind_managed_split(self, config: Record, split_file: Path) -> Record:
        bound = deepcopy(config)
        factory = policy.battery_factory(bound)
        if (
            factory is not None
            and str(factory.get("type", "")).casefold() in policy.MANAGED_SPLIT_FACTORIES
        ):
            factory.setdefault("params", {})["split_file"] = str(Path(split_file).resolve())
        return bound

    def normalize_claimed_versions(
        self, versions: list[str], components: list[Record]
    ) -> list[str]:
        return policy.normalize_claimed_versions(versions, components)

    def export_script(self) -> Path:
        return _EXPORT_SCRIPT

    def data_formats(self) -> DeeplatformDataFormats:
        return self._data_formats

    def model_features(self) -> DeeplatformModelFeatures:
        return self._model_features

    def federated_support(self) -> FederatedSupport | None:
        return build_federated_support()

    # ---- public provider surface ----

    def environment(self) -> dict[str, str]:
        return {
            "PYTHONDONTWRITEBYTECODE": "1",
            "PYTHONPATH": os.pathsep.join([str(self.runtime), str(self.settings.provider_root)]),
            "XDG_CACHE_HOME": str(self.roots.training_cache),
            "MPLCONFIGDIR": str(self.roots.provider_cache("matplotlib")),
            "HF_HOME": str(self.roots.provider_cache("huggingface")),
            "WANDB_DIR": str(self.roots.provider_cache("wandb")),
        }

    def _ensure_runtime(self) -> None:
        self._seeder.ensure()

    def start(self) -> None:
        """Prepare the runtime, then warm validation."""
        with self._lifecycle_lock:
            if self._started or self._closed:
                return
            self._started = True

        try:
            # Seeding is cheap after the first run.  Pruning is a separate host
            # decision, made once the container knows which revisions are kept.
            self._ensure_runtime()
        except DomainError as exc:
            logging.getLogger(__name__).info("Training runtime is unavailable: %s", exc.message)
            self._startup_notes.append(f"runtime unavailable: {exc.message}")
        except OSError as exc:
            logging.getLogger(__name__).info("Training runtime is unavailable: %s", exc)
            self._startup_notes.append(f"runtime unavailable: {exc}")
        else:
            self._runtime_ready = True

        def warm() -> None:
            try:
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

    def prune_runtime(self, keep: set[str]) -> list[str]:
        """Remove revisions not active, not in ``keep`` and not the previous one."""
        if not self._runtime_ready:
            return []
        retained = set(keep)
        previous = self._seeder.previous_revision
        if previous:
            retained.add(previous)
        try:
            removed = execute(
                RUNTIME_REVISIONS,
                self.roots,
                referenced=retained,
                active=PROVIDER_COMMIT,
                previous=previous,
            )
        except OSError as exc:
            self._startup_notes.append(f"runtime pruning failed: {exc}")
            return []
        if removed:
            self._startup_notes.append("pruned runtime revisions: " + ", ".join(sorted(removed)))
        else:
            self._startup_notes.append("runtime pruning: no revisions removed")
        return removed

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

    def prepare(self, materialized: Record) -> PreparedRun:
        return self._execution.prepare(materialized)

    def attach_federated_server(self, server: Callable[[], FederatedServer | None]) -> None:
        self._federated_server = server

    def prepare_federated_client(self, request: Record) -> Record:
        return self._execution.prepare_federated_client(request)

    def spawn(self, prepared: PreparedRun) -> ProcessReceipt:
        return self._execution.spawn(prepared)

    def observe(self, receipt: ProcessReceipt) -> Record:
        return self._execution.observe(receipt)

    def signal(self, receipt: ProcessReceipt, stage: str) -> Record:
        return self._execution.signal(receipt, stage)


def create_provider(
    settings: Settings,
    *,
    experiment_root: Path | None = None,
    storage_root: Path | None = None,
) -> DeeplatformGateway:
    """Plugin entry point used by :func:`batteryland.providers.registry.load_provider`."""
    return DeeplatformGateway(
        settings,
        experiment_root=experiment_root,
        storage_root=storage_root,
    )

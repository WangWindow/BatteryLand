"""Compose concrete infrastructure at the outside edge of the application."""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from contextlib import ExitStack
from dataclasses import replace
from pathlib import Path
from typing import TYPE_CHECKING, Any

from batteryland.analysis.runs.index_jobs import AnalysisIndexService
from batteryland.analysis.runs.service import AnalysisRunService
from batteryland.analysis.single_model.service import SingleModelService
from batteryland.app.composition import build_federated_server, build_scheduler
from batteryland.app.config import Settings
from batteryland.audit.service import OperationLogService
from batteryland.common.storage import LocalSourceFiles, ManagedArtifacts
from batteryland.datasets.assets.service import ResourceService
from batteryland.datasets.batteries.audit.service import AnalysisAuditService
from batteryland.datasets.batteries.service import AnalysisService as BatteryAnalysisService
from batteryland.datasets.catalog.indexer import FixedCatalogIndexer
from batteryland.datasets.catalog.logical import LogicalDatasetService
from batteryland.datasets.catalog.service import CatalogStatusService
from batteryland.datasets.descriptor import DatasetDescriptors
from batteryland.datasets.splits.service import SplitService
from batteryland.db.database import Database
from batteryland.db.documents.store import SQLiteDocumentStore
from batteryland.experiments.artifacts.export.service import ModelExportService
from batteryland.experiments.artifacts.service import ArtifactService
from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.experiments.components.service import ComponentService
from batteryland.experiments.results.service import ResultService
from batteryland.experiments.results.storage import LocalResultFiles
from batteryland.experiments.service import ValidatedExperimentService
from batteryland.experiments.training.runs import TrainingRunService
from batteryland.federated_server.manager import (
    FederatedServerProcess,
    clear_current_server,
    set_current_server,
)
from batteryland.providers.data_formats import ProviderDataFormats
from batteryland.providers.registry import load_provider
from batteryland.scheduler.core import RuntimeLease
from batteryland.storage.roots import StorageRoots

if TYPE_CHECKING:
    from batteryland.analysis.domain_shift.model_features import ModelFeatureExtractor
    from batteryland.analysis.domain_shift.service import DomainShiftService


class _LazyDomainShift:
    """Forward domain-shift calls to the container's cached service."""

    def __init__(self, container: Container) -> None:
        self._container = container

    def analyze(self, request: dict[str, Any]) -> dict[str, Any]:
        return self._container.domain_shift.analyze(request)


class Container:
    def __init__(
        self,
        settings: Settings,
    ) -> None:
        self.settings = settings
        self.roots = StorageRoots(settings.data_dir)
        # Domain-shift and model-feature services pull in pandas/scipy/sklearn. Build
        # them on first use so ordinary API and CLI startup never pays for them.
        self._lazy_lock = threading.RLock()
        self._model_features: ModelFeatureExtractor | None = None
        self._domain_shift: DomainShiftService | None = None
        # Startup releases what it acquired in reverse order. These cleanups stop
        # workers, connections and the lease; they never delete existing files.
        self._startup_cleanups: list[Callable[[], None]] = []
        try:
            self.lease = RuntimeLease(settings.data_dir)
            self._startup_cleanups.append(self.lease.close)
            self.database = Database(self.roots.database)
            self._startup_cleanups.append(self.database.engine.dispose)
            self.database.initialize()
            self._compose(settings)
            try:
                self.receipt_reconciliation = self.training_runs.reconcile_receipts()
                self.database.receipt_reconciliation = self.receipt_reconciliation.summary()
            except Exception:
                # Receipt recovery is maintenance: a failure must not stop startup.
                logging.getLogger(__name__).exception("Execution receipt reconciliation failed")
                self.receipt_reconciliation = None
        except BaseException:
            self._release_startup_resources()
            raise
        # Rollback hooks are not needed after startup succeeds; normal close
        # follows its own explicit order below.
        self._startup_cleanups.clear()

    def _release_startup_resources(self) -> None:
        while self._startup_cleanups:
            cleanup = self._startup_cleanups.pop()
            try:
                cleanup()
            except Exception:
                logging.getLogger(__name__).exception("Startup cleanup failed")

    def _compose(self, settings: Settings) -> None:
        self._compose_core(settings)
        training_settings, experiment_root, formats = self._compose_data(settings)
        self._compose_analysis(settings, formats)
        self._compose_experiments(settings, training_settings, experiment_root)
        self._compose_scheduler()

    def _compose_core(self, settings: Settings) -> None:
        self.documents = SQLiteDocumentStore(self.database.unit_of_work)
        self.operation_logs = OperationLogService(self.database.unit_of_work)
        # The server is platform-owned: one manager per process, shared with the
        # coordinator that spawns room controllers.
        self.federated_server = build_federated_server(self)
        self.federated_server_process: FederatedServerProcess = self.federated_server.process
        set_current_server(self.federated_server_process)
        self._startup_cleanups.append(lambda: clear_current_server(self.federated_server_process))

    def _compose_data(self, settings: Settings) -> tuple[Settings, Path, ProviderDataFormats]:
        training_settings = replace(settings, data_dir=self.roots.training)
        experiment_root = self.roots.experiments
        self.provider = load_provider(
            training_settings,
            experiment_root=experiment_root,
            storage_root=settings.data_dir,
        )
        # Stop provider background work if any later composition step fails.
        self._startup_cleanups.append(self.provider.close)
        formats = self.provider.data_formats()
        self.dataset_descriptors = DatasetDescriptors(settings.source_roots, formats)
        self.resources = ResourceService(
            self.database.unit_of_work,
            LocalSourceFiles(
                settings.source_roots,
                fingerprint_cache_path=self.roots.fingerprint_cache,
            ),
            descriptors=self.dataset_descriptors,
            formats=formats,
        )
        self.splits = SplitService(
            self.database.unit_of_work, self.documents, self.resources.files, formats
        )
        self.logical_datasets = LogicalDatasetService(self.database.unit_of_work)
        self.catalog_status = CatalogStatusService(self.database.unit_of_work)
        self.catalog_indexer = FixedCatalogIndexer(
            settings,
            self.resources,
            self.database.unit_of_work,
            self.splits,
            formats,
            descriptors=self.dataset_descriptors,
        )
        self.provider.start()
        try:
            with self.database.unit_of_work() as unit:
                referenced = unit.validated_inputs.provider_commits()
            self.provider.prune_runtime(referenced)
        except Exception:
            # Runtime retention is maintenance: a failure must not stop startup.
            logging.getLogger(__name__).exception("Training runtime pruning failed")
        return training_settings, experiment_root, formats

    def _compose_experiments(
        self,
        settings: Settings,
        training_settings: Settings,
        experiment_root: Path,
    ) -> None:
        self.checkpoints = CheckpointService(
            self.database.unit_of_work,
            self.roots.checkpoints,
            settings.data_dir,
            settings.checkpoint_limit,
            provider=self.provider,
        )
        self.artifacts = ArtifactService(
            self.database.unit_of_work,
            self.provider,
            ManagedArtifacts(settings.data_dir),
            self.checkpoints,
        )
        self.components = ComponentService(
            self.database.unit_of_work,
            self.provider,
            self.artifacts,
            runtime_root=self.provider.runtime,
            provider_root=settings.provider_root,
        )
        self.training_runs = TrainingRunService(
            training_settings,
            self.provider,
            self.splits,
            experiment_root=experiment_root,
            storage_root=settings.data_dir,
            checkpoints=self.checkpoints,
            components=self.components,
            descriptors=self.dataset_descriptors,
            units=self.database.unit_of_work,
        )
        self.validated_experiments = ValidatedExperimentService(
            self.database.unit_of_work,
            settings.validation_secret,
            self.splits,
            self.checkpoints,
            provider=self.provider,
        )
        self.results = ResultService(
            self.database.unit_of_work, self.documents, LocalResultFiles(settings.data_dir)
        )
        self.single_model = SingleModelService(settings, self.database.unit_of_work)
        self.model_exports = ModelExportService(
            settings,
            self.database.unit_of_work,
            self.artifacts,
            self.checkpoints,
            provider=self.provider,
        )

    def _compose_analysis(self, settings: Settings, formats: ProviderDataFormats) -> None:
        self.battery_analysis = BatteryAnalysisService(
            self.database.unit_of_work,
            self.resources.files,
            source_roots=settings.source_roots,
            formats=formats,
            data_dir=settings.data_dir,
            descriptors=self.dataset_descriptors,
            wait_seconds=settings.analysis_wait_seconds,
            timeout_seconds=settings.analysis_timeout_seconds,
            memory_limit_bytes=settings.analysis_memory_limit_bytes,
            workers=settings.analysis_workers,
        )
        # Close the analysis workers if any later composition step fails.
        self._startup_cleanups.append(self.battery_analysis.close)
        self.battery_analysis.start()
        self.battery_audits = AnalysisAuditService(
            self.database.unit_of_work,
            self.battery_analysis.labels,
            dataset_roots=sorted({path.resolve() for path in settings.source_roots.values()}),
        )

    def _compose_scheduler(self) -> None:
        self.scheduler = build_scheduler(self)
        self.analysis_runs = AnalysisRunService(
            self.database.unit_of_work,
            self.scheduler,
            # The forwarding service keeps listing runs (and API startup) from
            # importing the domain-shift stack just because this is constructed.
            _LazyDomainShift(self),
        )
        self.analysis_index = AnalysisIndexService(
            self.scheduler, self.analysis_runs, self.operation_logs
        )

    @property
    def model_features(self) -> ModelFeatureExtractor:
        # Sync route handlers run in a threadpool, so two first requests can arrive together.
        if self._model_features is None:
            with self._lazy_lock:
                if self._model_features is None:
                    from batteryland.analysis.domain_shift.model_features import (
                        ModelFeatureExtractor,
                    )

                    self._model_features = ModelFeatureExtractor(
                        self.settings, self.database.unit_of_work, self.provider.model_features()
                    )
        return self._model_features

    @property
    def domain_shift(self) -> DomainShiftService:
        if self._domain_shift is None:
            with self._lazy_lock:
                if self._domain_shift is None:
                    from batteryland.analysis.domain_shift.service import DomainShiftService

                    self._domain_shift = DomainShiftService(
                        self.settings, self.database.unit_of_work, self.model_features
                    )
        return self._domain_shift

    def close(self) -> None:
        callbacks: list[Callable[[], None]] = [
            self.federated_server_process.stop,
            self.provider.close,
            self.battery_analysis.close,
            self.model_exports.close,
        ]
        # Never instantiate the lazy domain-shift service just to close it.
        if self._domain_shift is not None:
            callbacks.append(self._domain_shift.close)
        callbacks.extend([self.database.engine.dispose, self.lease.close])
        # ExitStack runs the callbacks in reverse order and keeps going if one
        # raises, so a failing provider close cannot strand workers or the lease.
        with ExitStack() as stack:
            for callback in reversed(callbacks):
                stack.callback(callback)
        clear_current_server(self.federated_server_process)

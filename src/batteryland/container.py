"""Compose concrete infrastructure at the outside edge of the application."""

from __future__ import annotations

import logging
import threading
from dataclasses import replace
from pathlib import Path
from typing import TYPE_CHECKING, Any

from batteryland.analysis.runs.index_jobs import AnalysisIndexService
from batteryland.analysis.runs.service import AnalysisRunService
from batteryland.analysis.single_model.service import SingleModelService
from batteryland.audit.service import OperationLogService
from batteryland.bundles.host import PACKAGED_FIRST_PARTY_ROOT
from batteryland.bundles.registry import FirstPartyRegistry
from batteryland.bundles.service import BundleService
from batteryland.common.errors import DomainError
from batteryland.common.storage import LocalSourceFiles, ManagedArtifacts
from batteryland.config import Settings
from batteryland.datasets.analysis.audit_service import AnalysisAuditService
from batteryland.datasets.analysis.jobs import AnalysisIndexExecutor, AnalysisIndexStore
from batteryland.datasets.analysis.service import AnalysisService as BatteryAnalysisService
from batteryland.datasets.assets.service import ResourceService
from batteryland.datasets.catalog.indexer import FixedCatalogIndexer
from batteryland.datasets.catalog.logical import LogicalDatasetService
from batteryland.datasets.catalog.service import CatalogStatusService
from batteryland.datasets.descriptor import DatasetDescriptors
from batteryland.datasets.federated.service import FederatedSplitService
from batteryland.datasets.splits.service import SplitService
from batteryland.db.database import Database
from batteryland.db.documents.store import SQLiteDocumentStore
from batteryland.experiments.artifacts.export.service import create_model_export_service
from batteryland.experiments.artifacts.service import ArtifactService
from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.experiments.components.service import ComponentService
from batteryland.experiments.results.service import ResultService
from batteryland.experiments.results.storage import LocalResultFiles
from batteryland.experiments.scheduler.training_executor import TrainingJobExecutor
from batteryland.experiments.scheduler.training_store import TrainingJobStore
from batteryland.experiments.training.runs import TrainingRunService
from batteryland.experiments.validated import ValidatedExperimentService
from batteryland.provider.data_formats import ProviderDataFormats
from batteryland.provider.registry import load_provider
from batteryland.scheduler.core import (
    LocalJobStore,
    PlanningConfig,
    ResourceSampler,
    RuntimeLease,
    SchedulerCore,
)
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


class _UnavailableModelExports:
    """Fail-closed stand-in when the export bundle cannot be resolved."""

    def export(self, experiment_id: str, precision: str = "fp32") -> tuple[Path, str]:
        raise DomainError("provider_unavailable", "模型导出捆绑包未启用或不可用")

    def lease(self, path: Path) -> None:
        return None

    def release(self, path: Path) -> None:
        return None

    def close(self) -> None:
        return None


class Container:
    def __init__(
        self,
        settings: Settings,
        first_party_root: Path | None = None,
    ) -> None:
        self.settings = settings
        self.roots = StorageRoots(settings.data_dir)
        self.first_party_root = (
            Path(first_party_root) if first_party_root is not None else PACKAGED_FIRST_PARTY_ROOT
        )
        self.lease = RuntimeLease(settings.data_dir)
        # Domain-shift and model-feature services pull in pandas/scipy/sklearn. Build
        # them on first use so ordinary API and CLI startup never pays for them.
        self._lazy_lock = threading.RLock()
        self._model_features: ModelFeatureExtractor | None = None
        self._domain_shift: DomainShiftService | None = None
        try:
            self.database = Database(self.roots.database)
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
            if hasattr(self, "provider"):
                self.provider.close()
            if hasattr(self, "database"):
                self.database.engine.dispose()
            self.lease.close()
            raise

    def _compose(self, settings: Settings) -> None:
        self._compose_core()
        training_settings, experiment_root, formats = self._compose_data(settings)
        self._compose_experiments(settings, training_settings, experiment_root)
        self._compose_analysis(settings, formats)
        self._compose_scheduler(settings)

    def _compose_core(self) -> None:
        self.documents = SQLiteDocumentStore(self.database.unit_of_work)
        self.operation_logs = OperationLogService(self.database.unit_of_work)
        self.bundles = BundleService(
            self.database.unit_of_work,
            self.roots.bundles,
            trusted_ui_root=self.first_party_root,
        )
        self.bundle_registry = FirstPartyRegistry(
            self.database.unit_of_work,
            self.first_party_root,
        )
        try:
            self.bundle_registry.sync()
        except Exception:
            # Bundle sync is maintenance; a broken packaged tree must not stop
            # the rest of the application from starting.
            logging.getLogger(__name__).exception("First-party bundle sync failed")

    def _compose_data(self, settings: Settings) -> tuple[Settings, Path, ProviderDataFormats]:
        training_settings = replace(settings, data_dir=self.roots.training)
        experiment_root = self.roots.experiments
        self.provider = load_provider(
            training_settings,
            experiment_root=experiment_root,
            storage_root=settings.data_dir,
        )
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
        try:
            self.model_exports = create_model_export_service(
                settings,
                self.roots,
                self.database.unit_of_work,
                self.artifacts,
                self.checkpoints,
                provider=self.provider,
                first_party_root=self.first_party_root,
            )
        except Exception:
            # A broken or disabled bundle must not stop the rest of startup.
            # The route-level failure is reported when someone tries to export.
            logging.getLogger(__name__).exception("Model export bundle unavailable")
            self.model_exports = _UnavailableModelExports()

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
        self.battery_analysis.start()
        self.federated_splits = FederatedSplitService(
            self.database.unit_of_work,
            self.splits,
            self.battery_analysis.labels,
        )
        # The analysis labels this service needs are composed after the training
        # services; wire the capability once it exists.
        self.training_runs.federated_splits = self.federated_splits
        self.validated_experiments.federated_splits = self.federated_splits
        self.battery_audits = AnalysisAuditService(
            self.database.unit_of_work,
            self.battery_analysis.labels,
            dataset_roots=sorted({path.resolve() for path in settings.source_roots.values()}),
        )

    def _compose_scheduler(self, settings: Settings) -> None:
        training_store = TrainingJobStore(self.database.unit_of_work)
        analysis_store = AnalysisIndexStore(self.database.unit_of_work)
        self.scheduler = SchedulerCore(
            scheduler_root=self.roots.scheduler,
            probe=ResourceSampler(),
            store=LocalJobStore(
                self.database.unit_of_work,
                [training_store, analysis_store],
            ),
            executors=[
                TrainingJobExecutor(
                    self.training_runs,
                    self.results,
                    self.artifacts,
                    training_store,
                ),
                AnalysisIndexExecutor(self.battery_analysis),
            ],
            planning=PlanningConfig(
                max_jobs_per_gpu=settings.max_jobs_per_gpu,
                min_free_bytes=settings.min_free_gpu_bytes,
            ),
            queue_view=self.validated_experiments.queue,
        )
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
        for name in ("provider", "battery_analysis", "model_exports"):
            target = getattr(self, name, None)
            if target is not None:
                target.close()
        domain_shift = getattr(self, "_domain_shift", None)
        if domain_shift is not None:
            domain_shift.close()
        database = getattr(self, "database", None)
        if database is not None:
            database.engine.dispose()
        lease = getattr(self, "lease", None)
        if lease is not None:
            lease.close()

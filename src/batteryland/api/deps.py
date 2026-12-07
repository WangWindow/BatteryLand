"""Typed dependency accessors for the services assembled in the container.

Route modules depend on these accessors instead of reaching into
``request.app.state.container`` and casting it themselves.  This module is the
only place that takes the container off the application state.
"""

from __future__ import annotations

from typing import cast

from fastapi import Request

from batteryland.analysis.domain_shift.service import DomainShiftService
from batteryland.analysis.runs.index_jobs import AnalysisIndexService
from batteryland.analysis.runs.service import AnalysisRunService
from batteryland.analysis.single_model.service import SingleModelService
from batteryland.audit.service import OperationLogService
from batteryland.bundles.service import BundleService
from batteryland.config import Settings
from batteryland.container import Container
from batteryland.datasets.analysis.audit_service import AnalysisAuditService
from batteryland.datasets.analysis.service import AnalysisService as BatteryAnalysisService
from batteryland.datasets.assets.service import ResourceService
from batteryland.datasets.catalog.logical import LogicalDatasetService
from batteryland.datasets.catalog.service import CatalogStatusService
from batteryland.datasets.federated.service import FederatedSplitService
from batteryland.datasets.splits.service import SplitService
from batteryland.experiments.artifacts.export.service import ModelExportService
from batteryland.experiments.artifacts.service import ArtifactService
from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.experiments.components.service import ComponentService
from batteryland.experiments.results.service import ResultService
from batteryland.experiments.training.runs import TrainingRunService
from batteryland.experiments.validated import ValidatedExperimentService
from batteryland.scheduler.core import SchedulerCore

__all__ = [
    "get_analysis_index",
    "get_analysis_runs",
    "get_artifacts",
    "get_battery_analysis",
    "get_battery_audits",
    "get_bundles",
    "get_catalog_status",
    "get_checkpoints",
    "get_components",
    "get_container",
    "get_domain_shift",
    "get_federated_splits",
    "get_live_scheduler",
    "get_logical_datasets",
    "get_model_exports",
    "get_operation_logs",
    "get_resources",
    "get_results",
    "get_scheduler_core",
    "get_settings",
    "get_single_model",
    "get_splits",
    "get_training_runs",
    "get_validated_experiments",
]


def get_container(request: Request) -> Container:
    """Return the composition root created by the application lifespan."""
    return cast(Container, request.app.state.container)


def get_settings(request: Request) -> Settings:
    return get_container(request).settings


def get_operation_logs(request: Request) -> OperationLogService:
    return get_container(request).operation_logs


def get_bundles(request: Request) -> BundleService:
    return get_container(request).bundles


def get_resources(request: Request) -> ResourceService:
    return get_container(request).resources


def get_catalog_status(request: Request) -> CatalogStatusService:
    return get_container(request).catalog_status


def get_logical_datasets(request: Request) -> LogicalDatasetService:
    return get_container(request).logical_datasets


def get_splits(request: Request) -> SplitService:
    return get_container(request).splits


def get_federated_splits(request: Request) -> FederatedSplitService:
    return get_container(request).federated_splits


def get_battery_analysis(request: Request) -> BatteryAnalysisService:
    return get_container(request).battery_analysis


def get_battery_audits(request: Request) -> AnalysisAuditService:
    return get_container(request).battery_audits


def get_analysis_runs(request: Request) -> AnalysisRunService:
    return get_container(request).analysis_runs


def get_analysis_index(request: Request) -> AnalysisIndexService:
    return get_container(request).analysis_index


def get_domain_shift(request: Request) -> DomainShiftService:
    return get_container(request).domain_shift


def get_single_model(request: Request) -> SingleModelService:
    return get_container(request).single_model


def get_artifacts(request: Request) -> ArtifactService:
    return get_container(request).artifacts


def get_model_exports(request: Request) -> ModelExportService:
    return get_container(request).model_exports


def get_components(request: Request) -> ComponentService:
    return get_container(request).components


def get_results(request: Request) -> ResultService:
    return get_container(request).results


def get_checkpoints(request: Request) -> CheckpointService:
    return get_container(request).checkpoints


def get_training_runs(request: Request) -> TrainingRunService:
    return get_container(request).training_runs


def get_validated_experiments(request: Request) -> ValidatedExperimentService:
    return get_container(request).validated_experiments


def get_scheduler_core(request: Request) -> SchedulerCore:
    """The always-present scheduler used by the queue and job endpoints."""
    return get_container(request).scheduler


def get_live_scheduler(request: Request) -> SchedulerCore | None:
    """The scheduler running the local monitor loop, if it was started."""
    return cast(SchedulerCore | None, getattr(request.app.state, "scheduler", None))

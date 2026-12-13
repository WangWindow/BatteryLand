"""Compose the scheduler and its per-kind adapters in one place.

The container and the acceptance tests both call :func:`build_scheduler`, so a
new job kind is wired once instead of being duplicated in two roots.
"""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path
from typing import TYPE_CHECKING

from batteryland.datasets.batteries.pipeline.jobs import AnalysisIndexExecutor, AnalysisIndexStore
from batteryland.experiments.training.training_executor import TrainingJobExecutor
from batteryland.experiments.training.training_store import TrainingJobStore
from batteryland.federated_server.manager import FederatedServerProcess
from batteryland.federated_server.service import FederatedServerService
from batteryland.scheduler.contract import JobBackend, JobExecutor, ResourceProbe
from batteryland.scheduler.core import (
    LocalJobStore,
    PlanningConfig,
    ResourceSampler,
    SchedulerCore,
)
from batteryland.storage.roots import StorageRoots

if TYPE_CHECKING:
    from batteryland.app.container import Container
    from batteryland.datasets.batteries.service import AnalysisService
    from batteryland.experiments.training.runs import TrainingRunService


def _adapters(
    container: Container,
    *,
    training: TrainingRunService | None,
    analysis: AnalysisService | None,
) -> tuple[tuple[JobBackend, JobExecutor], ...]:
    """Pair each job backend with the executor that drives it."""
    units = container.database.unit_of_work
    training_store = TrainingJobStore(units)
    analysis_store = AnalysisIndexStore(units)
    return (
        (
            training_store,
            TrainingJobExecutor(
                training or container.training_runs,
                container.results,
                container.artifacts,
                training_store,
            ),
        ),
        (
            analysis_store,
            AnalysisIndexExecutor(analysis if analysis is not None else container.battery_analysis),
        ),
    )


def _validate_adapters(
    adapters: Sequence[tuple[JobBackend, JobExecutor]],
) -> tuple[list[JobBackend], list[JobExecutor]]:
    """Reject a pair whose kinds disagree and any kind registered twice."""
    backends: list[JobBackend] = []
    executors: list[JobExecutor] = []
    seen: set[str] = set()
    for backend, executor in adapters:
        if backend.kind != executor.kind:
            raise ValueError(
                f"Scheduler backend/executor kind mismatch: {backend.kind!r} != {executor.kind!r}"
            )
        if backend.kind in seen:
            raise ValueError(f"Duplicate scheduler job kind: {backend.kind!r}")
        seen.add(backend.kind)
        backends.append(backend)
        executors.append(executor)
    return backends, executors


def build_federated_server(container: Container) -> FederatedServerService:
    """Build the platform-owned server manager and its strategy view."""
    process = FederatedServerProcess(container.settings)
    return FederatedServerService(process, lambda: container.provider.federated_support())


def build_scheduler(
    container: Container,
    *,
    data_dir: Path | None = None,
    sampler: ResourceProbe | None = None,
    training: TrainingRunService | None = None,
    analysis: AnalysisService | None = None,
    max_jobs_per_gpu: int | None = None,
) -> SchedulerCore:
    """Build the scheduler the application and tests both run."""
    backends, executors = _validate_adapters(
        _adapters(container, training=training, analysis=analysis)
    )
    settings = container.settings
    scheduler_root = (
        StorageRoots(data_dir).scheduler if data_dir is not None else container.roots.scheduler
    )
    return SchedulerCore(
        scheduler_root=scheduler_root,
        probe=sampler or ResourceSampler(),
        store=LocalJobStore(container.database.unit_of_work, backends),
        executors=executors,
        planning=PlanningConfig(
            max_jobs_per_gpu=(
                max_jobs_per_gpu if max_jobs_per_gpu is not None else settings.max_jobs_per_gpu
            ),
            min_free_bytes=settings.min_free_gpu_bytes,
        ),
        queue_view=container.validated_experiments.queue,
    )

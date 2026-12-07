"""Composition helper for tests and application wiring.

It is deliberately thin: the container is the real composition root.  Tests use
the same helper so scheduler wiring stays in one place instead of being copied
into every acceptance fixture.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from batteryland.datasets.analysis.jobs import AnalysisIndexExecutor, AnalysisIndexStore
from batteryland.experiments.scheduler.training_executor import TrainingJobExecutor
from batteryland.experiments.scheduler.training_store import TrainingJobStore
from batteryland.scheduler.contract import ResourceProbe
from batteryland.scheduler.core import (
    LocalJobStore,
    PlanningConfig,
    ResourceSampler,
    SchedulerCore,
)
from batteryland.storage.roots import StorageRoots


def build_scheduler(
    container: Any,
    *,
    data_dir: Path | None = None,
    sampler: ResourceProbe | None = None,
    training: Any | None = None,
    results: Any | None = None,
    artifacts: Any | None = None,
    analysis: Any | None = None,
    max_jobs_per_gpu: int | None = None,
    min_free_bytes: int | None = None,
) -> SchedulerCore:
    units = container.database.unit_of_work
    training_store = TrainingJobStore(units)
    analysis_store = AnalysisIndexStore(units)
    store = LocalJobStore(units, [training_store, analysis_store])
    training_executor = TrainingJobExecutor(
        training or container.training_runs,
        results or container.results,
        artifacts or container.artifacts,
        training_store,
    )
    analysis_executor = AnalysisIndexExecutor(
        analysis if analysis is not None else container.battery_analysis
    )
    settings = container.settings
    planning = PlanningConfig(
        max_jobs_per_gpu=(
            max_jobs_per_gpu if max_jobs_per_gpu is not None else settings.max_jobs_per_gpu
        ),
        min_free_bytes=(
            min_free_bytes if min_free_bytes is not None else settings.min_free_gpu_bytes
        ),
    )
    return SchedulerCore(
        scheduler_root=StorageRoots(data_dir or settings.data_dir).scheduler,
        probe=sampler or ResourceSampler(),
        store=store,
        executors=[training_executor, analysis_executor],
        planning=planning,
        queue_view=container.validated_experiments.queue,
    )

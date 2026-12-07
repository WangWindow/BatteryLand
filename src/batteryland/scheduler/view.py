"""The single view of a persisted scheduler job.

Both the jobs list and the analysis-index job endpoints render through this
builder, so a field added to one job kind cannot drift from the other.  The
kind-specific parts are the display name, the device spelling and which record
identifies the associated experiment.
"""

from __future__ import annotations

from typing import Any

from batteryland.scheduler.contract import JobProgressRecord, JobRecord
from batteryland.scheduler.states import (
    ANALYSIS_INDEX_JOB_NAME,
    ANALYSIS_INDEX_REBUILD_JOB_NAME,
    LIVE_JOB_STATES,
    PAUSED_STATE,
    QUEUED_STATE,
)

ANALYSIS_INDEX_KIND = "analysis_index"


def job_view(record: JobRecord, progress: JobProgressRecord | None) -> dict[str, Any]:
    """Render one job in the shape of the API's ``SchedulerJob`` model."""
    analysis = record.kind == ANALYSIS_INDEX_KIND
    force = bool(record.payload.get("force"))
    if analysis:
        name = ANALYSIS_INDEX_REBUILD_JOB_NAME if force else ANALYSIS_INDEX_JOB_NAME
    else:
        name = record.name
    return {
        "id": record.id,
        "kind": record.kind,
        "name": name,
        "state": record.state,
        "force": force,
        "requested_device": "cpu" if analysis else record.requested_device,
        "assigned_device": "cpu" if analysis else record.assigned_device,
        "created_at": record.created_at,
        "started_at": record.started_at,
        "finished_at": record.finished_at,
        "progress": progress.to_record() if progress is not None else None,
        "error": record.error,
        "experiment_id": None if analysis else record.id,
    }


def uses_live_progress(record: JobRecord) -> bool:
    """Whether the executor may know fresher progress than the stored row."""
    if record.kind == ANALYSIS_INDEX_KIND:
        return record.state in LIVE_JOB_STATES
    return record.state not in {QUEUED_STATE, PAUSED_STATE}

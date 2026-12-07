"""Application service for the analysis-index job lifecycle.

The route used to orchestrate submission, the analysis-run record and the
operation log itself, and to gate pause/resume/cancel.  That use case lives
here so the HTTP edge only translates requests and responses.
"""

from __future__ import annotations

from batteryland.analysis.runs.service import AnalysisRunService
from batteryland.audit.record import OperationLogEntry
from batteryland.audit.service import OperationLogService
from batteryland.common.errors import DomainError
from batteryland.scheduler.contract import JobRecord
from batteryland.scheduler.core import SchedulerCore
from batteryland.scheduler.states import (
    ANALYSIS_INDEX_JOB_NAME,
    ANALYSIS_INDEX_REBUILD_JOB_NAME,
    PAUSED_STATE,
    TERMINAL_JOB_STATES,
)

ANALYSIS_INDEX_KIND = "analysis_index"


class AnalysisIndexService:
    """Start, pause, resume and cancel the one analysis-index job."""

    def __init__(
        self,
        scheduler: SchedulerCore,
        runs: AnalysisRunService,
        operations: OperationLogService,
    ) -> None:
        self.scheduler = scheduler
        self.runs = runs
        self.operations = operations

    def start(self, *, source_ids: list[str] | None, force: bool) -> JobRecord:
        row = self.scheduler.submit(
            ANALYSIS_INDEX_KIND,
            {"source_ids": source_ids, "force": force},
            requested_device="cpu",
            min_free_bytes=0,
        )
        self.runs.record_battery_index(row.id, force=force, source_ids=source_ids)
        name = ANALYSIS_INDEX_REBUILD_JOB_NAME if force else ANALYSIS_INDEX_JOB_NAME
        self.operations.record(
            OperationLogEntry(
                category="scheduler",
                action="启动分析索引",
                target_kind="analysis_index",
                target_id=row.id,
                target_name=name,
                summary=f"启动{name}",
                detail={
                    "force": force,
                    "source_count": len(source_ids) if source_ids is not None else None,
                },
            )
        )
        return row

    def pause(self, job_id: str) -> JobRecord:
        row = self.scheduler.job(job_id)
        if row.state in TERMINAL_JOB_STATES:
            raise DomainError("conflict", "A finished job cannot be paused")
        if row.state != PAUSED_STATE:
            row = self.scheduler.pause_job(job_id)
        return row

    def resume(self, job_id: str) -> JobRecord:
        row = self.scheduler.job(job_id)
        if row.state in TERMINAL_JOB_STATES:
            raise DomainError("conflict", "A finished job cannot be resumed")
        if row.state == PAUSED_STATE:
            row = self.scheduler.resume_job(job_id)
        return row

    def cancel(self, job_id: str) -> JobRecord:
        row = self.scheduler.job(job_id)
        if row.state not in TERMINAL_JOB_STATES:
            previous = row.state
            force = bool(row.payload.get("force"))
            row = self.scheduler.cancel_job(job_id)
            name = ANALYSIS_INDEX_REBUILD_JOB_NAME if force else ANALYSIS_INDEX_JOB_NAME
            self.operations.record(
                OperationLogEntry(
                    category="scheduler",
                    action="取消分析索引",
                    target_kind="analysis_index",
                    target_id=job_id,
                    target_name=name,
                    summary=f"取消{name}",
                    detail={"previous_state": previous},
                )
            )
        return row

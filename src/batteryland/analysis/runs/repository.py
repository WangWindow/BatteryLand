"""Storage for the analysis runs that scheduled analyses record."""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from batteryland.db.contracts import Record
from batteryland.db.models import AnalysisRunRow


def run_value(row: AnalysisRunRow) -> Record:
    return {
        "id": row.id,
        "kind": row.kind,
        "title": row.title,
        "state": row.state,
        "progress_done": row.progress_done,
        "progress_total": row.progress_total,
        "progress_unit": row.progress_unit,
        "params": row.params or {},
        "summary": row.summary,
        "error": row.error,
        "scheduler_job_id": row.scheduler_job_id,
        "created_at": row.created_at,
        "started_at": row.started_at,
        "finished_at": row.finished_at,
        "archived_at": row.archived_at,
    }


class SqlAnalysisRunRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def create(
        self,
        *,
        kind: str,
        title: str,
        params: Record,
        state: str = "queued",
        progress_done: int = 0,
        progress_total: int = 0,
        progress_unit: str | None = None,
        result: Record | None = None,
        summary: str | None = None,
        error: str | None = None,
        scheduler_job_id: str | None = None,
        started_at: str | None = None,
        finished_at: str | None = None,
    ) -> Record:
        row = AnalysisRunRow(
            kind=kind,
            title=title,
            state=state,
            progress_done=progress_done,
            progress_total=progress_total,
            progress_unit=progress_unit,
            params=params,
            result=result,
            summary=summary,
            error=error,
            scheduler_job_id=scheduler_job_id,
            started_at=started_at,
            finished_at=finished_at,
        )
        self.session.add(row)
        self.session.flush()
        return run_value(row)

    def find_for_job(self, job_id: str, *, include_archived: bool = False) -> Record | None:
        statement = select(AnalysisRunRow).where(AnalysisRunRow.scheduler_job_id == job_id)
        if not include_archived:
            statement = statement.where(AnalysisRunRow.archived_at.is_(None))
        row = self.session.scalar(statement.order_by(AnalysisRunRow.created_at).limit(1))
        return run_value(row) if row is not None else None

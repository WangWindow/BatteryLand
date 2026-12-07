"""Paged, non-destructive storage for analysis runs and their linked jobs."""

from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session, defer

from batteryland.db.contracts import Record
from batteryland.db.models import AnalysisRunRow, SchedulerJobRow

UPDATABLE = frozenset(
    {
        "state",
        "title",
        "progress_done",
        "progress_total",
        "progress_unit",
        "params",
        "result",
        "summary",
        "error",
        "scheduler_job_id",
        "started_at",
        "finished_at",
        "archived_at",
    }
)


def run_value(row: AnalysisRunRow, *, include_result: bool = False) -> Record:
    value = {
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
    if include_result:
        value["result"] = row.result
    return value


def _job_value(row: SchedulerJobRow) -> Record:
    return {
        "id": row.id,
        "state": row.state,
        "progress": row.progress or {},
        "error": row.error,
        "started_at": row.started_at,
        "finished_at": row.finished_at,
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

    def get(
        self,
        identity: str,
        *,
        include_archived: bool = False,
        include_result: bool = False,
    ) -> Record | None:
        row = self.session.get(AnalysisRunRow, identity)
        if row is None or (row.archived_at is not None and not include_archived):
            return None
        return run_value(row, include_result=include_result)

    def find_for_job(self, job_id: str, *, include_archived: bool = False) -> Record | None:
        statement = select(AnalysisRunRow).where(AnalysisRunRow.scheduler_job_id == job_id)
        if not include_archived:
            statement = statement.where(AnalysisRunRow.archived_at.is_(None))
        row = self.session.scalar(statement.order_by(AnalysisRunRow.created_at).limit(1))
        return run_value(row) if row is not None else None

    def list(
        self,
        *,
        q: str | None,
        kind: str | None,
        state: str | None,
        page: int,
        page_size: int,
    ) -> Record:
        # The list response never includes the stored result; defer it so SQLAlchemy
        # does not decode every JSON document just to throw it away.
        statement = (
            select(AnalysisRunRow)
            .options(defer(AnalysisRunRow.result))
            .where(AnalysisRunRow.archived_at.is_(None))
        )
        if q:
            statement = statement.where(
                or_(
                    AnalysisRunRow.title.contains(q, autoescape=True),
                    AnalysisRunRow.summary.contains(q, autoescape=True),
                )
            )
        if kind:
            statement = statement.where(AnalysisRunRow.kind == kind)
        if state:
            statement = statement.where(AnalysisRunRow.state == state)
        total = self.session.scalar(
            select(func.count()).select_from(statement.order_by(None).subquery())
        )
        rows = self.session.scalars(
            statement.order_by(AnalysisRunRow.created_at.desc(), AnalysisRunRow.id.desc())
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
        return {
            "items": [run_value(row) for row in rows],
            "total": int(total or 0),
            "page": page,
            "page_size": page_size,
        }

    def save(self, identity: str, values: Record) -> Record:
        row = self.session.get(AnalysisRunRow, identity)
        if row is None:
            raise KeyError(identity)
        unknown = set(values) - UPDATABLE
        if unknown:
            raise ValueError(f"Unknown analysis run fields: {', '.join(sorted(unknown))}")
        for name, value in values.items():
            setattr(row, name, value)
        self.session.flush()
        return run_value(row)

    def archive(self, identity: str, when: str) -> Record | None:
        row = self.session.get(AnalysisRunRow, identity)
        if row is None:
            return None
        if row.archived_at is None:
            row.archived_at = when
            self.session.flush()
        return run_value(row)

    def job(self, job_id: str) -> Record | None:
        row = self.session.get(SchedulerJobRow, job_id)
        return _job_value(row) if row is not None else None

    def jobs(self, job_ids: Sequence[str]) -> dict[str, Record]:
        """Load several linked jobs in one query for a paged list mirror."""
        identifiers = list(dict.fromkeys(job_ids))
        if not identifiers:
            return {}
        rows = self.session.scalars(
            select(SchedulerJobRow).where(SchedulerJobRow.id.in_(identifiers))
        )
        return {row.id: _job_value(row) for row in rows}

"""Persisted scope and progress counters for one analysis index job."""

from __future__ import annotations

from sqlalchemy import case, func, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from batteryland.common.time import utc_now
from batteryland.datasets.batteries.store.values import SessionRepository
from batteryland.db.contracts import Record
from batteryland.db.models import AnalysisJobScopeRow, BatteryAnalysisStatusRow


class AnalysisJobStateRepository(SessionRepository):
    def job_progress(self, job_id: str) -> Record:
        """Count a job's members from stored rows in one indexed aggregate."""
        totals = self.session.execute(
            select(
                func.sum(
                    case(
                        (
                            BatteryAnalysisStatusRow.job_outcome.in_(("pending", "done")),
                            1,
                        ),
                        else_=0,
                    )
                ),
                func.sum(case((BatteryAnalysisStatusRow.job_outcome == "done", 1), else_=0)),
                func.sum(case((BatteryAnalysisStatusRow.job_outcome == "skipped", 1), else_=0)),
            ).where(BatteryAnalysisStatusRow.job_id == job_id)
        ).one()
        return {
            "total": int(totals[0] or 0),
            "done": int(totals[1] or 0),
            "up_to_date": int(totals[2] or 0),
        }

    def current_job_id(self) -> str | None:
        row = self.session.get(AnalysisJobScopeRow, 1)
        return row.job_id if row is not None else None

    def set_current_job(self, job_id: str | None) -> None:
        statement = sqlite_insert(AnalysisJobScopeRow).values(
            id=1, job_id=job_id, updated_at=utc_now()
        )
        statement = statement.on_conflict_do_update(
            index_elements=[AnalysisJobScopeRow.id],
            set_={"job_id": statement.excluded.job_id, "updated_at": statement.excluded.updated_at},
        )
        self.session.execute(statement)
        self.session.flush()

    def pending_members(self, job_id: str) -> list[str]:
        rows = self.session.scalars(
            select(BatteryAnalysisStatusRow.battery_id).where(
                BatteryAnalysisStatusRow.job_id == job_id,
                BatteryAnalysisStatusRow.job_outcome == "pending",
            )
        )
        return list(rows)

    def clear_job(self, job_id: str) -> None:
        """Drop one job's membership so a cancel leaves no stale counters."""
        self.session.execute(
            update(BatteryAnalysisStatusRow)
            .where(BatteryAnalysisStatusRow.job_id == job_id)
            .values(job_id=None, job_outcome=None)
        )

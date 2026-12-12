"""Per-battery analysis status, index counters and target listings."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from sqlalchemy import and_, case, delete, func, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from batteryland.common.time import utc_now
from batteryland.datasets.batteries.contract import SCHEMA_VERSION
from batteryland.datasets.batteries.store.values import SessionRepository, status_value
from batteryland.db.contracts import Record
from batteryland.db.models import (
    BatteryAnalysisRow,
    BatteryAnalysisStatusRow,
    BatteryRow,
    DataSourceRow,
)


class AnalysisStatusRepository(SessionRepository):
    def status(self, battery_id: str) -> Record | None:
        row = self.session.get(BatteryAnalysisStatusRow, battery_id)
        return status_value(row) if row is not None else None

    def statuses(self, battery_ids: Sequence[str]) -> dict[str, Record]:
        unique = list(dict.fromkeys(battery_ids))
        if not unique:
            return {}
        rows = self.session.scalars(
            select(BatteryAnalysisStatusRow).where(BatteryAnalysisStatusRow.battery_id.in_(unique))
        )
        return {row.battery_id: status_value(row) for row in rows}

    def save_status(
        self,
        battery_id: str,
        *,
        content_sha256: str | None,
        file_stamp: Sequence[int] | None,
        state: str,
        error: str | None = None,
        job: tuple[str | None, str | None] | None = None,
    ) -> Record:
        arguments: dict[str, Any] = {
            "battery_id": battery_id,
            "content_sha256": content_sha256,
            "file_stamp": list(file_stamp) if file_stamp is not None else None,
            "state": state,
            "error": error,
            "updated_at": utc_now(),
        }
        if job is not None:
            arguments["job_id"], arguments["job_outcome"] = job
        statement = sqlite_insert(BatteryAnalysisStatusRow).values(**arguments)
        statement = statement.on_conflict_do_update(
            index_elements=[BatteryAnalysisStatusRow.battery_id],
            set_={name: statement.excluded[name] for name in arguments if name != "battery_id"},
        )
        self.session.execute(statement)
        self.session.flush()
        row = self.session.get(BatteryAnalysisStatusRow, battery_id)
        return status_value(row) if row is not None else arguments

    def save_statuses(self, entries: Sequence[Record]) -> None:
        """Upsert many per-battery statuses in a handful of statements.

        Entries that carry ``job_id``/``job_outcome`` update the membership in the
        same statement; entries without them leave an existing membership alone.
        Mixed batches are split so every multi-row insert has one column shape.
        """
        if not entries:
            return
        updated_at = utc_now()
        base_columns = ("battery_id", "content_sha256", "file_stamp", "state", "error")
        groups: dict[bool, list[Record]] = {False: [], True: []}
        for entry in entries:
            groups["job_id" in entry or "job_outcome" in entry].append(entry)
        for with_job, group in groups.items():
            if not group:
                continue
            columns = (*base_columns, "job_id", "job_outcome") if with_job else base_columns
            for offset in range(0, len(group), 400):
                arguments = []
                for entry in group[offset : offset + 400]:
                    item: Record = {
                        "battery_id": entry["battery_id"],
                        "content_sha256": entry.get("content_sha256"),
                        "file_stamp": (
                            list(entry["file_stamp"])
                            if entry.get("file_stamp") is not None
                            else None
                        ),
                        "state": entry["state"],
                        "error": entry.get("error"),
                    }
                    if with_job:
                        item["job_id"] = entry.get("job_id")
                        item["job_outcome"] = entry.get("job_outcome")
                    item["updated_at"] = updated_at
                    arguments.append(item)
                statement = sqlite_insert(BatteryAnalysisStatusRow).values(arguments)
                statement = statement.on_conflict_do_update(
                    index_elements=[BatteryAnalysisStatusRow.battery_id],
                    set_={
                        name: statement.excluded[name]
                        for name in (*columns, "updated_at")
                        if name != "battery_id"
                    },
                )
                self.session.execute(statement)
        self.session.flush()

    def counts(self) -> Record:
        total = self.session.scalar(select(func.count()).select_from(BatteryRow)) or 0
        analyzed = (
            self.session.scalar(
                select(func.count())
                .select_from(BatteryAnalysisStatusRow)
                .join(
                    BatteryAnalysisRow,
                    BatteryAnalysisRow.content_sha256 == BatteryAnalysisStatusRow.content_sha256,
                )
                .where(
                    BatteryAnalysisStatusRow.state == "ready",
                    BatteryAnalysisRow.status == "ready",
                    BatteryAnalysisRow.schema_version == SCHEMA_VERSION,
                )
            )
            or 0
        )
        failed = (
            self.session.scalar(
                select(func.count())
                .select_from(BatteryAnalysisStatusRow)
                .where(BatteryAnalysisStatusRow.state == "failed")
            )
            or 0
        )
        # Queued work is a stored fact too, so the API never has to compare a
        # stored pending count with an in-memory heap length that lags it.
        queued = (
            self.session.scalar(
                select(func.count())
                .select_from(BatteryAnalysisStatusRow)
                .where(BatteryAnalysisStatusRow.state.in_(("queued", "running")))
            )
            or 0
        )
        return {"total": total, "analyzed": analyzed, "failed": failed, "queued": queued}

    def coverage_by_source(self, source_ids: Sequence[str] | None = None) -> list[Record]:
        """Per-source totals and ready/failed counts for analysis history summaries."""
        analyzed = case(
            (
                and_(
                    BatteryAnalysisStatusRow.state == "ready",
                    BatteryAnalysisRow.status == "ready",
                    BatteryAnalysisRow.schema_version == SCHEMA_VERSION,
                ),
                1,
            ),
            else_=0,
        )
        failed = case((BatteryAnalysisStatusRow.state == "failed", 1), else_=0)
        statement = (
            select(
                DataSourceRow.id,
                DataSourceRow.name,
                func.count(BatteryRow.id),
                func.sum(analyzed),
                func.sum(failed),
            )
            .select_from(DataSourceRow)
            .join(BatteryRow, BatteryRow.source_id == DataSourceRow.id)
            .outerjoin(
                BatteryAnalysisStatusRow,
                BatteryAnalysisStatusRow.battery_id == BatteryRow.id,
            )
            .outerjoin(
                BatteryAnalysisRow,
                BatteryAnalysisRow.content_sha256 == BatteryAnalysisStatusRow.content_sha256,
            )
            .group_by(DataSourceRow.id, DataSourceRow.name)
            .order_by(DataSourceRow.name, DataSourceRow.id)
        )
        if source_ids is not None:
            if not source_ids:
                return []
            statement = statement.where(DataSourceRow.id.in_(list(source_ids)))
        return [
            {
                "source_id": identity,
                "name": name,
                "total": int(total or 0),
                "analyzed": int(done or 0),
                "failed": int(broken or 0),
                "pending": max(0, int(total or 0) - int(done or 0) - int(broken or 0)),
            }
            for identity, name, total, done, broken in self.session.execute(statement)
        ]

    def audit_fingerprint(self) -> Record:
        """Cheap identity of the analysis state behind quality and integrity.

        Every analysis write is followed by ``save_status`` in the same unit of
        work, so the newest status ``updated_at`` changes when the index or a
        link advances. Counting the rows still catches catalogue additions and
        removals. Source names are included because the summaries group by them.
        """
        latest_status = self.session.scalar(select(func.max(BatteryAnalysisStatusRow.updated_at)))
        sources = tuple(
            (source_id, name)
            for source_id, name in self.session.execute(
                select(DataSourceRow.id, DataSourceRow.name).order_by(DataSourceRow.id)
            )
        )
        return {
            **self.counts(),
            "latest_status_at": latest_status,
            "sources": sources,
        }

    def ready_content_shas(self) -> set[str]:
        """Content digests that already have a ready analysis at the current schema."""
        rows = self.session.scalars(
            select(BatteryAnalysisRow.content_sha256).where(
                BatteryAnalysisRow.status == "ready",
                BatteryAnalysisRow.schema_version == SCHEMA_VERSION,
            )
        )
        return set(rows)

    def targets(self, source_ids: Sequence[str] | None = None) -> list[Record]:
        statement = (
            select(
                BatteryRow.id,
                BatteryRow.source_id,
                BatteryRow.file_name,
                BatteryRow.relative_key,
                DataSourceRow.root_alias,
            )
            .join(DataSourceRow, DataSourceRow.id == BatteryRow.source_id)
            .order_by(BatteryRow.source_id, BatteryRow.file_name)
        )
        if source_ids is not None:
            if not source_ids:
                return []
            statement = statement.where(BatteryRow.source_id.in_(list(source_ids)))
        return [
            {
                "battery_id": identity,
                "source_id": source_id,
                "file_name": file_name,
                "relative_key": relative_key,
                "root_alias": root_alias,
            }
            for identity, source_id, file_name, relative_key, root_alias in self.session.execute(
                statement
            )
        ]

    def duplicate_count(self, content_sha256: str, battery_id: str) -> int:
        """Count other battery identities linked to the same content digest.

        Only rows in ``battery_analysis_status`` that already point at this digest
        are counted, so identical copies contribute only once they are analyzed or
        linked by fingerprint.
        """
        return (
            self.session.scalar(
                select(func.count())
                .select_from(BatteryAnalysisStatusRow)
                .where(
                    BatteryAnalysisStatusRow.content_sha256 == content_sha256,
                    BatteryAnalysisStatusRow.battery_id != battery_id,
                )
            )
            or 0
        )

    def ready_identities(self) -> list[str]:
        """Battery ids with a ready analysis, ordered by source name then relative key."""
        rows = self.session.execute(
            select(BatteryRow.id)
            .join(DataSourceRow, DataSourceRow.id == BatteryRow.source_id)
            .join(
                BatteryAnalysisStatusRow,
                BatteryAnalysisStatusRow.battery_id == BatteryRow.id,
            )
            .join(
                BatteryAnalysisRow,
                BatteryAnalysisRow.content_sha256 == BatteryAnalysisStatusRow.content_sha256,
            )
            .where(
                BatteryAnalysisStatusRow.state == "ready",
                BatteryAnalysisRow.status == "ready",
                BatteryAnalysisRow.schema_version == SCHEMA_VERSION,
            )
            .order_by(DataSourceRow.name, BatteryRow.relative_key, BatteryRow.id)
        )
        return [identity for (identity,) in rows]

    def delete_for_batteries(self, battery_ids: Sequence[str]) -> None:
        if not battery_ids:
            return
        self.session.execute(
            delete(BatteryAnalysisStatusRow).where(
                BatteryAnalysisStatusRow.battery_id.in_(list(battery_ids))
            )
        )

    def requeue_running(self) -> None:
        """Return per-file markers left running by a previous process to the queue."""
        self.session.execute(
            update(BatteryAnalysisStatusRow)
            .where(BatteryAnalysisStatusRow.state == "running")
            .values(state="queued", updated_at=utc_now())
        )

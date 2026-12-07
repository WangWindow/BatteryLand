"""Persistence for content-addressed analyses and per-cycle projections."""

from collections.abc import Sequence
from typing import Any

from sqlalchemy import and_, case, delete, func, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from batteryland.datasets.analysis.rules import SCHEMA_VERSION
from batteryland.db.contracts import Record
from batteryland.db.models import (
    AnalysisJobScopeRow,
    BatteryAnalysisRow,
    BatteryAnalysisStatusRow,
    BatteryCycleCacheRow,
    BatteryRow,
    DataSourceRow,
    utc_now,
)


def analysis_value(row: BatteryAnalysisRow) -> Record:
    return {
        "content_sha256": row.content_sha256,
        "schema_version": row.schema_version,
        "status": row.status,
        "error": row.error,
        "metadata": row.metadata_json,
        "cycles": row.cycles,
        "trajectory": row.trajectory,
        "first_discharge_ah": row.first_discharge_ah,
        "nominal_window_ah": row.nominal_window_ah,
        "cycle_count": row.cycle_count,
        "cycle_min": row.cycle_min,
        "cycle_max": row.cycle_max,
        "valid_discharge_points": row.valid_discharge_points,
        "details": row.details,
        "created_at": row.created_at,
    }


def status_value(row: BatteryAnalysisStatusRow) -> Record:
    return {
        "battery_id": row.battery_id,
        "content_sha256": row.content_sha256,
        "file_stamp": row.file_stamp,
        "state": row.state,
        "error": row.error,
        "job_id": row.job_id,
        "job_outcome": row.job_outcome,
        "updated_at": row.updated_at,
    }


def cache_value(row: BatteryCycleCacheRow) -> Record:
    return {
        "content_sha256": row.content_sha256,
        "kind": row.kind,
        "params_hash": row.params_hash,
        "cycle": row.cycle,
        "payload": row.payload,
        "created_at": row.created_at,
    }


class SqlAnalysisRepository:
    """Keep writes to a single upsert statement so SQLite snapshots cannot deadlock."""

    def __init__(self, session: Session) -> None:
        self.session = session

    def analysis(self, content_sha256: str) -> Record | None:
        row = self.session.get(BatteryAnalysisRow, content_sha256)
        return analysis_value(row) if row is not None else None

    def save_analysis(self, value: Record) -> Record:
        arguments: dict[str, Any] = {
            "content_sha256": value["content_sha256"],
            "schema_version": value.get("schema_version", 1),
            "status": value.get("status", "ready"),
            "error": value.get("error"),
            "metadata": value.get("metadata") or {},
            "cycles": value.get("cycles") or {},
            "trajectory": value.get("trajectory") or {},
            "details": value.get("details") or {},
            "cycle_min": value.get("cycle_min"),
            "cycle_max": value.get("cycle_max"),
            "first_discharge_ah": value.get("first_discharge_ah"),
            "nominal_window_ah": value.get("nominal_window_ah"),
            "cycle_count": value.get("cycle_count", 0),
            "valid_discharge_points": value.get("valid_discharge_points", 0),
        }
        statement = sqlite_insert(BatteryAnalysisRow).values(**arguments)
        statement = statement.on_conflict_do_update(
            index_elements=[BatteryAnalysisRow.content_sha256],
            set_={name: statement.excluded[name] for name in arguments if name != "content_sha256"},
        )
        self.session.execute(statement)
        self.session.flush()
        row = self.session.get(BatteryAnalysisRow, arguments["content_sha256"])
        return analysis_value(row) if row is not None else arguments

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

    def trajectory_analyses(self, content_shas: Sequence[str]) -> dict[str, Record]:
        """Load only the metadata and trajectory columns a trajectory page needs."""
        unique = list(dict.fromkeys(content_shas))
        if not unique:
            return {}
        values: dict[str, Record] = {}
        for offset in range(0, len(unique), 500):
            rows = self.session.execute(
                select(
                    BatteryAnalysisRow.content_sha256,
                    BatteryAnalysisRow.status,
                    BatteryAnalysisRow.schema_version,
                    BatteryAnalysisRow.metadata_json,
                    BatteryAnalysisRow.trajectory,
                ).where(BatteryAnalysisRow.content_sha256.in_(unique[offset : offset + 500]))
            )
            for content_sha256, status, schema_version, metadata, trajectory in rows:
                values[content_sha256] = {
                    "content_sha256": content_sha256,
                    "status": status,
                    "schema_version": schema_version,
                    "metadata": metadata,
                    "trajectory": trajectory,
                }
        return values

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

    def cycle_cache(
        self, content_sha256: str, kind: str, params_hash: str, cycle: int
    ) -> Record | None:
        row = self.session.get(BatteryCycleCacheRow, (content_sha256, kind, params_hash, cycle))
        return cache_value(row) if row is not None else None

    def save_cycle_cache(
        self, content_sha256: str, kind: str, params_hash: str, cycle: int, payload: Record
    ) -> Record:
        arguments: dict[str, Any] = {
            "content_sha256": content_sha256,
            "kind": kind,
            "params_hash": params_hash,
            "cycle": cycle,
            "payload": payload,
        }
        statement = sqlite_insert(BatteryCycleCacheRow).values(**arguments)
        statement = statement.on_conflict_do_update(
            index_elements=[
                BatteryCycleCacheRow.content_sha256,
                BatteryCycleCacheRow.kind,
                BatteryCycleCacheRow.params_hash,
                BatteryCycleCacheRow.cycle,
            ],
            set_={"payload": statement.excluded.payload},
        )
        self.session.execute(statement)
        self.session.flush()
        row = self.session.get(BatteryCycleCacheRow, (content_sha256, kind, params_hash, cycle))
        return cache_value(row) if row is not None else arguments

    def latest_analysis_at(self) -> str | None:
        return self.session.scalar(select(func.max(BatteryAnalysisRow.created_at)))

    @staticmethod
    def _classification_select():
        return (
            select(
                BatteryRow.id,
                BatteryRow.source_id,
                DataSourceRow.name,
                DataSourceRow.root_alias,
                BatteryRow.file_name,
                BatteryRow.relative_key,
                BatteryRow.file_size_bytes,
                BatteryRow.modified_at_ns,
                BatteryAnalysisRow.content_sha256,
                BatteryAnalysisRow.cycle_count,
                BatteryAnalysisRow.cycle_min,
                BatteryAnalysisRow.cycle_max,
                BatteryAnalysisRow.first_discharge_ah,
                BatteryAnalysisRow.nominal_window_ah,
                BatteryAnalysisRow.valid_discharge_points,
                BatteryAnalysisRow.metadata_json,
                BatteryAnalysisRow.details,
            )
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

    @staticmethod
    def _classification_value(row) -> Record:
        (
            battery_id,
            source_id,
            source_name,
            root_alias,
            file_name,
            relative_key,
            file_size_bytes,
            modified_at_ns,
            content_sha256,
            cycle_count,
            cycle_min,
            cycle_max,
            first_discharge_ah,
            nominal_window_ah,
            valid_discharge_points,
            metadata,
            details,
        ) = row
        return {
            "battery_id": battery_id,
            "source_id": source_id,
            "source_name": source_name,
            "root_alias": root_alias,
            "file_name": file_name,
            "relative_key": relative_key,
            "file_size_bytes": file_size_bytes,
            "modified_at_ns": modified_at_ns,
            "content_sha256": content_sha256,
            "cycle_count": cycle_count,
            "cycle_min": cycle_min,
            "cycle_max": cycle_max,
            "first_discharge_ah": first_discharge_ah,
            "nominal_window_ah": nominal_window_ah,
            "valid_discharge_points": valid_discharge_points,
            "metadata": metadata,
            "details": details,
        }

    def classification_rows(self, source_ids: Sequence[str] | None = None) -> list[Record]:
        """Return ready analyses with the identity and audit fields the UI needs."""
        if source_ids is not None and not source_ids:
            return []
        statement = self._classification_select()
        if source_ids is not None:
            statement = statement.where(BatteryRow.source_id.in_(list(source_ids)))
        return [self._classification_value(row) for row in self.session.execute(statement)]

    def classification_keys(self, source_ids: Sequence[str] | None = None) -> list[Record]:
        """Ordered battery ids and content digests without decoding any JSON column."""
        if source_ids is not None and not source_ids:
            return []
        statement = (
            select(BatteryRow.id, BatteryAnalysisRow.content_sha256)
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
        if source_ids is not None:
            statement = statement.where(BatteryRow.source_id.in_(list(source_ids)))
        return [
            {"battery_id": battery_id, "content_sha256": content_sha256}
            for battery_id, content_sha256 in self.session.execute(statement)
        ]

    def classification_rows_for(self, battery_ids: Sequence[str]) -> dict[str, Record]:
        """Load the full classification rows for one page of battery identities."""
        unique = list(dict.fromkeys(battery_ids))
        if not unique:
            return {}
        rows = []
        for offset in range(0, len(unique), 500):
            statement = self._classification_select().where(
                BatteryRow.id.in_(unique[offset : offset + 500])
            )
            rows.extend(self.session.execute(statement))
        return {row[0]: self._classification_value(row) for row in rows}

    def cycles_for(self, content_shas: Sequence[str]) -> dict[str, Record]:
        """Load only the stored cycle arrays needed for the current page."""
        unique = list(dict.fromkeys(content_shas))
        if not unique:
            return {}
        rows = self.session.execute(
            select(
                BatteryAnalysisRow.content_sha256,
                BatteryAnalysisRow.cycles,
            ).where(BatteryAnalysisRow.content_sha256.in_(unique))
        )
        return {content_sha256: cycles or {} for content_sha256, cycles in rows}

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

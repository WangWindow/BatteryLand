"""Persistence for content-addressed analyses and per-cycle projections."""

from collections.abc import Sequence
from typing import Any

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from batteryland.datasets.analysis.rules import SCHEMA_VERSION
from batteryland.db.contracts import Record
from batteryland.db.models import (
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
    ) -> Record:
        arguments: dict[str, Any] = {
            "battery_id": battery_id,
            "content_sha256": content_sha256,
            "file_stamp": list(file_stamp) if file_stamp is not None else None,
            "state": state,
            "error": error,
            "updated_at": utc_now(),
        }
        statement = sqlite_insert(BatteryAnalysisStatusRow).values(**arguments)
        statement = statement.on_conflict_do_update(
            index_elements=[BatteryAnalysisStatusRow.battery_id],
            set_={name: statement.excluded[name] for name in arguments if name != "battery_id"},
        )
        self.session.execute(statement)
        self.session.flush()
        row = self.session.get(BatteryAnalysisStatusRow, battery_id)
        return status_value(row) if row is not None else arguments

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
        return {"total": total, "analyzed": analyzed, "failed": failed}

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

    def classification_rows(self, source_ids: Sequence[str] | None = None) -> list[Record]:
        """Return ready analyses with the identity and audit fields the UI needs."""
        statement = (
            select(
                BatteryRow.id,
                BatteryRow.source_id,
                DataSourceRow.name,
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
        if source_ids is not None:
            if not source_ids:
                return []
            statement = statement.where(BatteryRow.source_id.in_(list(source_ids)))
        return [
            {
                "battery_id": battery_id,
                "source_id": source_id,
                "source_name": source_name,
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
                "metadata": metadata,
                "details": details,
            }
            for (
                battery_id,
                source_id,
                source_name,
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
                metadata,
                details,
            ) in self.session.execute(statement)
        ]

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

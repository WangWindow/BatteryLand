"""Content-addressed analyses and per-cycle projection caches."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert

from batteryland.datasets.batteries.store.values import (
    SessionRepository,
    analysis_value,
    cache_value,
)
from batteryland.db.contracts import Record
from batteryland.db.models import BatteryAnalysisRow, BatteryCycleCacheRow


class AnalysisContentRepository(SessionRepository):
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

    def latest_analysis_at(self) -> str | None:
        return self.session.scalar(select(func.max(BatteryAnalysisRow.created_at)))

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

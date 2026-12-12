"""Read models for classification pages and delivery checks."""

from __future__ import annotations

from collections.abc import Sequence

from sqlalchemy import select

from batteryland.datasets.batteries.contract import SCHEMA_VERSION
from batteryland.datasets.batteries.store.values import SessionRepository
from batteryland.db.contracts import Record
from batteryland.db.models import (
    BatteryAnalysisRow,
    BatteryAnalysisStatusRow,
    BatteryRow,
    DataSourceRow,
)


class AnalysisClassificationRepository(SessionRepository):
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

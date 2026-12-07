"""Row-to-record mappers shared by the analysis repository mixins."""

from __future__ import annotations

from sqlalchemy.orm import Session

from batteryland.db.contracts import Record
from batteryland.db.models import (
    BatteryAnalysisRow,
    BatteryAnalysisStatusRow,
    BatteryCycleCacheRow,
)


class SessionRepository:
    session: Session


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

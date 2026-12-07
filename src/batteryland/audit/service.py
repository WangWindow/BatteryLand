"""Operation-log service: appends via a unit of work and serves the paged list."""

from __future__ import annotations

from batteryland.audit.labels import CATEGORY_LABELS
from batteryland.audit.record import OperationLogEntry, record_operation
from batteryland.db.contracts import Record, UnitOfWorkFactory

__all__ = ["OperationLogService"]


class OperationLogService:
    def __init__(self, units: UnitOfWorkFactory) -> None:
        self.units = units

    def record(self, entry: OperationLogEntry) -> Record:
        with self.units() as unit:
            return record_operation(unit, entry)

    def list(self, *, q: str | None, category: str | None, page: int, page_size: int) -> Record:
        with self.units() as unit:
            return unit.operation_logs.list(q=q, category=category, page=page, page_size=page_size)

    @staticmethod
    def meta() -> Record:
        return {
            "categories": [
                {"value": value, "label": label} for value, label in CATEGORY_LABELS.items()
            ]
        }

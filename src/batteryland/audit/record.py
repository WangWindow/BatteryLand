"""Write one operation-log row inside an existing unit of work.

Callers that already own a transaction (every state-changing service) use
``record_operation(unit, entry)`` so the log commits exactly when the action
does.  Routes without a unit use ``OperationLogService.record``.
"""

from __future__ import annotations

from batteryland.db.contracts import OperationLogEntry, Record, UnitOfWork

__all__ = ["OperationLogEntry", "record_operation"]


def record_operation(unit: UnitOfWork, entry: OperationLogEntry) -> Record:
    return unit.operation_logs.add(entry)

"""Write one operation-log row inside an existing unit of work.

Callers that already own a transaction (every state-changing service) use
``record_operation(unit, ...)`` so the log commits exactly when the action does.
Routes without a unit use ``OperationLogService.record``.
"""

from __future__ import annotations

from batteryland.db.contracts import Record, UnitOfWork

__all__ = ["record_operation"]


def record_operation(
    unit: UnitOfWork,
    *,
    category: str,
    action: str,
    target_kind: str,
    target_id: str | None = None,
    target_name: str | None = None,
    summary: str,
    detail: Record | None = None,
    actor: str | None = None,
) -> Record:
    return unit.operation_logs.add(
        category=category,
        action=action,
        target_kind=target_kind,
        target_id=target_id,
        target_name=target_name,
        summary=summary,
        detail=detail,
        actor=actor,
    )

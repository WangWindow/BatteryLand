"""Paged, newest-first reads and append-only writes for the operation log."""

from __future__ import annotations

from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from batteryland.db.contracts import Record
from batteryland.db.models import OperationLogRow


def _value(row: OperationLogRow) -> Record:
    return {
        "id": row.id,
        "created_at": row.created_at,
        "category": row.category,
        "action": row.action,
        "target_kind": row.target_kind,
        "target_id": row.target_id,
        "target_name": row.target_name,
        "summary": row.summary,
        "detail": row.detail or {},
        "actor": row.actor,
    }


class SqlOperationLogRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def add(
        self,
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
        row = OperationLogRow(
            category=category,
            action=action,
            target_kind=target_kind,
            target_id=target_id,
            target_name=target_name,
            summary=summary,
            detail=detail or {},
            actor=actor,
        )
        self.session.add(row)
        self.session.flush()
        return _value(row)

    def list(self, *, q: str | None, category: str | None, page: int, page_size: int) -> Record:
        statement = select(OperationLogRow)
        if q:
            pattern = q
            statement = statement.where(
                or_(
                    OperationLogRow.summary.contains(pattern, autoescape=True),
                    OperationLogRow.target_name.contains(pattern, autoescape=True),
                )
            )
        if category:
            statement = statement.where(OperationLogRow.category == category)
        total = self.session.scalar(
            select(func.count()).select_from(statement.order_by(None).subquery())
        )
        rows = self.session.scalars(
            statement.order_by(OperationLogRow.created_at.desc(), OperationLogRow.id.desc())
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
        return {
            "items": [_value(row) for row in rows],
            "total": int(total or 0),
            "page": page,
            "page_size": page_size,
        }

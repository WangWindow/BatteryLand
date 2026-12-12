"""Persistence for versioned federated client partitions."""

from collections.abc import Sequence

from sqlalchemy import delete, or_, select
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from batteryland.common.errors import DomainError
from batteryland.datasets.assets.repository import battery_value, page_of
from batteryland.db.contracts import Record
from batteryland.db.models import BatteryRow, FederatedSplitRow


def _counts(payload: Record) -> Record:
    clients = payload.get("clients", [])
    return {
        "clients": len(clients),
        "members": sum(len(client.get("files", [])) for client in clients),
        "val": len(payload.get("val", [])),
        "test": len(payload.get("test", [])),
    }


def federated_split_value(row: FederatedSplitRow, *, include_payload: bool = True) -> Record:
    payload = row.payload or {}
    value: Record = {
        "id": row.id,
        "name": row.name,
        "dataset": row.dataset,
        "base_split_id": row.base_split_id,
        "base_split_version": row.base_split_version,
        "content_hash": row.content_hash,
        "method": row.method,
        "seed": row.seed,
        "client_count": row.client_count,
        "ratio": row.ratio,
        "alpha": row.alpha,
        "revision": row.revision,
        "counts": _counts(payload),
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }
    if include_payload:
        value["payload"] = payload
    return value


class SqlFederatedSplitRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def add(
        self,
        identity: str,
        *,
        name: str,
        dataset: str,
        base_split_id: str | None,
        base_split_version: int | None,
        content_hash: str,
        payload: Record,
        method: str,
        seed: int,
        client_count: int,
        ratio: float | None,
        alpha: float | None,
    ) -> Record:
        """Store one partition unless its content identity already exists.

        The first write is an ``INSERT ... ON CONFLICT DO NOTHING`` on the
        unique ``content_hash``, so concurrent creators serialize on SQLite's
        writer instead of racing a read-then-insert.  The loser re-reads the
        winner's row; this method always returns the row that owns the hash.
        """
        self.session.execute(
            sqlite_insert(FederatedSplitRow)
            .values(
                id=identity,
                name=name,
                dataset=dataset,
                base_split_id=base_split_id,
                base_split_version=base_split_version,
                content_hash=content_hash,
                payload=payload,
                method=method,
                seed=seed,
                client_count=client_count,
                ratio=ratio,
                alpha=alpha,
            )
            .on_conflict_do_nothing(index_elements=[FederatedSplitRow.content_hash])
        )
        self.session.flush()
        row = self.session.scalar(
            select(FederatedSplitRow).where(FederatedSplitRow.content_hash == content_hash)
        )
        if row is None:
            raise DomainError("storage_corrupt", "Federated split identity was not stored")
        return federated_split_value(row)

    def find_or_add(
        self,
        identity: str,
        *,
        name: str,
        dataset: str,
        base_split_id: str | None,
        base_split_version: int | None,
        content_hash: str,
        payload: Record,
        method: str,
        seed: int,
        client_count: int,
        ratio: float | None,
        alpha: float | None,
    ) -> tuple[Record, bool]:
        """Return the row for ``content_hash`` and whether this call inserted it."""
        record = self.add(
            identity,
            name=name,
            dataset=dataset,
            base_split_id=base_split_id,
            base_split_version=base_split_version,
            content_hash=content_hash,
            payload=payload,
            method=method,
            seed=seed,
            client_count=client_count,
            ratio=ratio,
            alpha=alpha,
        )
        return record, record["id"] == identity

    def get(self, identity: str) -> Record:
        row = self.session.get(FederatedSplitRow, identity)
        if row is None:
            raise DomainError("not_found", "未找到联邦划分")
        return federated_split_value(row)

    def find_by_content_hash(self, digest: str) -> Record | None:
        row = self.session.scalar(
            select(FederatedSplitRow).where(FederatedSplitRow.content_hash == digest)
        )
        return federated_split_value(row) if row is not None else None

    def list(self, query: str | None, page: int, page_size: int) -> Record:
        statement = select(FederatedSplitRow)
        if query and (value := query.strip()):
            statement = statement.where(
                or_(
                    FederatedSplitRow.name.contains(value, autoescape=True),
                    FederatedSplitRow.dataset.contains(value, autoescape=True),
                )
            )
        return page_of(
            self.session,
            statement.order_by(FederatedSplitRow.created_at.desc(), FederatedSplitRow.id.desc()),
            lambda row: federated_split_value(row, include_payload=False),
            page,
            page_size,
        )

    def members(
        self,
        source_ids: Sequence[str] | None,
        file_names: Sequence[str],
        query: str | None,
        page: int,
        page_size: int,
    ) -> Record:
        if not file_names:
            return {"items": [], "total": 0, "page": page, "page_size": page_size}
        statement = select(BatteryRow).where(BatteryRow.file_name.in_(list(file_names)))
        if source_ids is not None:
            if not source_ids:
                return {"items": [], "total": 0, "page": page, "page_size": page_size}
            statement = statement.where(BatteryRow.source_id.in_(list(source_ids)))
        if query and (value := query.strip()):
            escaped = value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
            pattern = f"%{escaped}%"
            statement = statement.where(
                or_(
                    BatteryRow.file_name.ilike(pattern, escape="\\"),
                    BatteryRow.relative_key.ilike(pattern, escape="\\"),
                )
            )
        return page_of(
            self.session,
            statement.order_by(BatteryRow.file_name, BatteryRow.id),
            battery_value,
            page,
            page_size,
        )

    def delete(self, identity: str) -> None:
        self.session.execute(delete(FederatedSplitRow).where(FederatedSplitRow.id == identity))
        self.session.flush()

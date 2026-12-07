"""Reads for the installed-bundle registry.

Stage 0 only reads this table.  Installation, enabling, activation and upgrades
belong to later stages and will add write methods then.
"""

from __future__ import annotations

import builtins

from sqlalchemy import select
from sqlalchemy.orm import Session

from batteryland.db.contracts import Record
from batteryland.db.models import InstalledBundleRow


def _value(row: InstalledBundleRow) -> Record:
    return {
        "id": row.id,
        "version": row.version,
        "manifest_sha256": row.manifest_sha256,
        "source": row.source,
        "source_ref": row.source_ref,
        "enabled": row.enabled,
        "active": row.active,
        "permissions": row.permissions or {},
        "settings": row.settings or {},
        "host_api": row.host_api,
        "status": row.status,
        "last_error": row.last_error,
        "installed_at": row.installed_at,
        "updated_at": row.updated_at,
    }


class SqlBundleRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def list(self) -> builtins.list[Record]:
        rows = self.session.scalars(
            select(InstalledBundleRow).order_by(InstalledBundleRow.id, InstalledBundleRow.version)
        )
        return [_value(row) for row in rows]

    def get(self, identity: str, version: str) -> Record | None:
        row = self.session.get(InstalledBundleRow, (identity, version))
        return None if row is None else _value(row)

    def versions(self, identity: str) -> builtins.list[Record]:
        rows = self.session.scalars(
            select(InstalledBundleRow)
            .where(InstalledBundleRow.id == identity)
            .order_by(InstalledBundleRow.version)
        )
        return [_value(row) for row in rows]

    def active(self, identity: str) -> Record | None:
        row = self.session.scalar(
            select(InstalledBundleRow).where(
                InstalledBundleRow.id == identity, InstalledBundleRow.active.is_(True)
            )
        )
        return None if row is None else _value(row)

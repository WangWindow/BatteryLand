"""Detect edits to migration files that a database has already applied.

Alembic stores revision identifiers only, so rewriting an applied migration is
invisible to ``upgrade head``. The database initializer records a SHA-256 for
each applied file outside the Alembic chain and refuses to start when a file no
longer matches its recorded digest.
"""

from __future__ import annotations

import hashlib
import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from alembic.config import Config
from alembic.script import ScriptDirectory
from sqlalchemy import Connection

logger = logging.getLogger(__name__)

MIGRATIONS_DIRECTORY = Path(__file__).parent
CHECKSUM_TABLE = "migration_checksums"
_CREATE_TABLE = (
    f"CREATE TABLE IF NOT EXISTS {CHECKSUM_TABLE} ("
    " revision TEXT PRIMARY KEY NOT NULL,"
    " sha256 TEXT NOT NULL,"
    " recorded_at TEXT NOT NULL"
    ")"
)
_INSERT = f"INSERT INTO {CHECKSUM_TABLE} (revision, sha256, recorded_at) VALUES (?, ?, ?)"


class MigrationIntegrityError(RuntimeError):
    """An already applied migration file was modified."""


def migration_config() -> Config:
    config = Config()
    config.set_main_option("script_location", str(MIGRATIONS_DIRECTORY))
    return config


def file_checksum(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _parents(revision: str | list[str] | tuple[str, ...] | None) -> list[str]:
    if revision is None:
        return []
    if isinstance(revision, str):
        return [revision]
    return list(revision)


def applied_migrations(config: Config, connection: Connection) -> list[tuple[str, Path]]:
    """Return applied migrations from base to head using the file tree and the head row."""
    script = ScriptDirectory.from_config(config)
    script_location = Path(config.get_main_option("script_location") or "")
    heads = [
        str(row[0]) for row in connection.exec_driver_sql("SELECT version_num FROM alembic_version")
    ]
    ordered: list[tuple[str, Path]] = []
    visited: set[str] = set()

    def visit(revision_id: str) -> None:
        if revision_id in visited:
            return
        revision = script.get_revision(revision_id)
        if revision is None:
            raise MigrationIntegrityError(
                f"Applied migration {revision_id} has no file in {script_location}"
            )
        visited.add(revision_id)
        for parent in _parents(revision.down_revision):
            visit(parent)
        path = Path(revision.path)
        if not path.is_absolute():
            path = script_location / path
        ordered.append((revision.revision, path))

    for head in heads:
        visit(head)
    return ordered


def _recorded(connection: Connection) -> dict[str, str]:
    return {
        str(row[0]): str(row[1])
        for row in connection.exec_driver_sql(f"SELECT revision, sha256 FROM {CHECKSUM_TABLE}")
    }


def verify_migrations(config: Config, connection: Connection) -> dict[str, Any]:
    """Verify recorded migration digests, recording a baseline or new revisions.

    Returns a small summary suitable for the ``doctor`` command.
    """
    connection.exec_driver_sql(_CREATE_TABLE)
    applied = applied_migrations(config, connection)
    recorded = _recorded(connection)
    now = datetime.now(UTC).isoformat()
    if not recorded:
        if applied:
            connection.exec_driver_sql(
                _INSERT,
                [(revision, file_checksum(path), now) for revision, path in applied],
            )
        logger.info(
            "Recorded migration checksum baseline for %d applied migration(s)",
            len(applied),
        )
        return {
            "head": applied[-1][0] if applied else None,
            "verified": len(applied),
            "baseline": True,
            "new": len(applied),
        }

    changed: list[tuple[str, str, str]] = []
    appended: list[tuple[str, str, str]] = []
    for revision, path in applied:
        current = file_checksum(path)
        previous = recorded.get(revision)
        if previous is None:
            appended.append((revision, current, now))
        elif previous != current:
            changed.append((revision, previous, current))
    if changed:
        revision, previous, current = changed[0]
        raise MigrationIntegrityError(
            f"Migration {revision} changed after it was applied "
            f"(recorded sha256 {previous}, current sha256 {current}). Refusing to start."
        )
    if appended:
        connection.exec_driver_sql(_INSERT, appended)
        logger.info("Recorded checksums for %d newly applied migration(s)", len(appended))
    return {
        "head": applied[-1][0] if applied else None,
        "verified": len(applied),
        "baseline": False,
        "new": len(appended),
    }

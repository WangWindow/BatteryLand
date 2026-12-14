import logging
import sqlite3
from collections.abc import Generator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

from alembic import command
from alembic.migration import MigrationContext
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, event
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session

from batteryland.common.errors import DomainError
from batteryland.db.contracts import UnitOfWork
from batteryland.db.migrations.integrity import (
    MigrationIntegrityError,
    migration_config,
    verify_migrations,
)
from batteryland.db.unit_of_work import SqlUnitOfWork
from batteryland.storage.roots import StorageRoots

logger = logging.getLogger(__name__)

BACKUP_KEEP = 2
BACKUP_GLOB = "platform-*-pre-*.sqlite"


class Database:
    def __init__(self, path: Path) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.engine = create_engine(f"sqlite:///{path}", connect_args={"autocommit": False})
        event.listen(self.engine, "connect", self._configure_connection)
        # Startup facts read this after the container's receipt reconciliation.
        self.receipt_reconciliation: str | None = None

    @staticmethod
    def _configure_connection(connection: Any, record: Any) -> None:
        previous = connection.autocommit
        connection.autocommit = True
        try:
            connection.execute("PRAGMA foreign_keys=ON")
            connection.execute("PRAGMA busy_timeout=5000")
        finally:
            connection.autocommit = previous

    def initialize(self) -> None:
        raw = self.engine.raw_connection()
        dbapi = raw.driver_connection
        assert dbapi is not None
        previous = dbapi.autocommit
        dbapi.autocommit = True
        try:
            dbapi.execute("PRAGMA journal_mode=WAL")
        finally:
            dbapi.autocommit = previous
            raw.close()
        config = migration_config()
        data_dir = self.path.parent.resolve()
        config.attributes["data_dir"] = str(data_dir)
        current, head = self._revisions(config)
        if current is not None and head is not None and current != head:
            backup = self._backup_database(data_dir, current)
            logger.info("Backed up database at %s before upgrading %s to %s", backup, current, head)
        with self.engine.begin() as connection:
            config.attributes["connection"] = connection
            command.upgrade(config, "head")
            # Alembic compares revision ids only; verify the applied files before
            # the process is allowed to serve a request.
            verify_migrations(config, connection)
            # Refresh SQLite's statistics once per process start. Without this the
            # planner keeps whatever query plans it made for an empty database.
            connection.exec_driver_sql("PRAGMA optimize")

    def _revisions(self, config: Any) -> tuple[str | None, str | None]:
        scripts = ScriptDirectory.from_config(config)
        head = scripts.get_current_head()
        with self.engine.connect() as connection:
            current = MigrationContext.configure(connection).get_current_revision()
        # A checkout behind the database cannot upgrade it. Repeated starts
        # must not rotate out the last usable pre-upgrade backups.
        if (
            current
            and current != head
            and not any(revision.revision == current for revision in scripts.walk_revisions())
        ):
            raise MigrationIntegrityError(
                f"Database revision {current} is missing from this checkout (head: {head}). "
                "Restore the matching migration files before starting."
            )
        return current, head

    def _backup_database(self, data_dir: Path, revision: str) -> Path:
        """Take a consistent snapshot before an upgrade changes the schema.

        Uses SQLite's online backup API rather than a file copy so a snapshot is
        still valid while the database is in WAL mode or another process holds a
        read transaction.  The migration must not start if this fails.
        """
        directory = StorageRoots(data_dir).backups
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%S.%fZ")
        target = directory / f"platform-{stamp}-pre-{revision}.sqlite"
        try:
            directory.mkdir(parents=True, exist_ok=True)
            source = sqlite3.connect(
                f"file:{quote(str(self.path.resolve()))}?mode=ro", uri=True, timeout=30
            )
            try:
                destination = sqlite3.connect(target, timeout=30)
                try:
                    source.backup(destination)
                finally:
                    destination.close()
            finally:
                source.close()
        except (OSError, sqlite3.Error) as exc:
            raise RuntimeError(
                f"Could not back up the database to {target} before migrating "
                f"from {revision}; the upgrade was not started: {exc}"
            ) from exc
        self._prune_backups(directory)
        return target

    @staticmethod
    def _prune_backups(directory: Path) -> None:
        backups = sorted(directory.glob(BACKUP_GLOB), key=lambda path: path.name, reverse=True)
        for stale in backups[BACKUP_KEEP:]:
            try:
                stale.unlink()
            except OSError:
                logger.warning("Could not remove old database backup %s", stale)

    @contextmanager
    def unit_of_work(self) -> Generator[UnitOfWork]:
        try:
            with Session(self.engine, expire_on_commit=False) as session, session.begin():
                yield SqlUnitOfWork(session)
        except IntegrityError as exc:
            raise DomainError(
                "conflict", "A unique identity or resource reference conflicts"
            ) from exc
        except OperationalError as exc:
            symbol = "storage_busy" if "locked" in str(exc.orig).lower() else "storage_corrupt"
            raise DomainError(symbol, "Storage operation could not be completed") from exc

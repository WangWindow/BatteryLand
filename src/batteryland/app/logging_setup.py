"""Configure backend logging once for the CLI entry points.

Everything outside this module keeps using the standard library logger names:
``batteryland.*`` for this package, ``uvicorn.error`` for server lifecycle and
``uvicorn.access`` for request lines.  This module decides where those records
go and how often an identical periodic failure is repeated.
"""

from __future__ import annotations

import logging
import logging.handlers
import os
import platform
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING, Any, TextIO

from uvicorn.logging import DefaultFormatter

from batteryland.app.config import Settings
from batteryland.common.storage import managed_directory_statistics
from batteryland.storage.roots import StorageRoots

if TYPE_CHECKING:
    from batteryland.providers.interface import TrainingProvider
    from batteryland.providers.records import ProviderFacts

LOG_FILENAME = "backend.log"
LOG_MAX_BYTES = 10 * 1024 * 1024
FILE_FORMAT = "%(asctime)s %(levelname)-8s %(name)s [%(threadName)s] %(message)s"
FAILURE_SUMMARY_INTERVAL_SECONDS = 10 * 60
_HANDLER_MARKER = "_batteryland_handler"

_ACTIVE_LOG_FILE: Path | None = None


def _marked(handler: logging.Handler) -> bool:
    return bool(getattr(handler, _HANDLER_MARKER, False))


def _detach_own_handlers(logger: logging.Logger) -> None:
    for handler in list(logger.handlers):
        if _marked(handler):
            logger.removeHandler(handler)
            handler.close()


def terminal_colors(stream: TextIO) -> bool:
    return stream.isatty() and not os.getenv("NO_COLOR") and os.getenv("TERM") != "dumb"


def _build_stderr_handler() -> logging.Handler:
    handler = logging.StreamHandler(sys.stderr)
    handler.setFormatter(
        DefaultFormatter("%(levelprefix)s %(message)s", use_colors=terminal_colors(sys.stderr))
    )
    setattr(handler, _HANDLER_MARKER, True)
    return handler


def _build_file_handler(settings: Settings, max_bytes: int) -> logging.Handler | None:
    path = settings.log_directory / LOG_FILENAME
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        handler = logging.handlers.RotatingFileHandler(
            path,
            maxBytes=max_bytes,
            backupCount=settings.log_backups,
            encoding="utf-8",
        )
    except OSError as exc:
        # A read-only data directory must not stop the service.  Say it once on
        # the stream an operator is already watching and continue without a file.
        print(
            f"warning: cannot create log file {path}: {exc}; continuing with stderr only",
            file=sys.stderr,
        )
        return None
    handler.setFormatter(logging.Formatter(FILE_FORMAT))
    setattr(handler, _HANDLER_MARKER, True)
    return handler


def configure_logging(settings: Settings, *, max_bytes: int = LOG_MAX_BYTES) -> Path | None:
    """Install the stderr and rotating-file handlers; return the log file path.

    The package logs at the configured level, third-party loggers keep the
    standard library WARNING default, uvicorn lifecycle messages use the same
    handlers and uvicorn access lines stay on stderr so the file stays readable.
    Calling this again replaces only the handlers owned by this module.
    """
    global _ACTIVE_LOG_FILE

    level = logging.getLevelNamesMapping()[settings.log_level]

    root = logging.getLogger()
    _detach_own_handlers(root)
    stderr_handler = _build_stderr_handler()
    root.addHandler(stderr_handler)
    file_handler = _build_file_handler(settings, max_bytes)
    if file_handler is not None:
        root.addHandler(file_handler)
        _ACTIVE_LOG_FILE = settings.log_directory / LOG_FILENAME
    else:
        _ACTIVE_LOG_FILE = None
    root.setLevel(logging.WARNING)

    package = logging.getLogger("batteryland")
    package.setLevel(level)
    package.propagate = True

    uvicorn_error = logging.getLogger("uvicorn.error")
    _detach_own_handlers(uvicorn_error)
    uvicorn_error.setLevel(level)
    uvicorn_error.propagate = True

    uvicorn_access = logging.getLogger("uvicorn.access")
    _detach_own_handlers(uvicorn_access)
    access_handler = _build_stderr_handler()
    setattr(access_handler, _HANDLER_MARKER, True)
    uvicorn_access.addHandler(access_handler)
    uvicorn_access.setLevel(logging.INFO)
    uvicorn_access.propagate = False

    return _ACTIVE_LOG_FILE


def reset_logging() -> None:
    """Remove the handlers installed by :func:`configure_logging` (for tests)."""
    global _ACTIVE_LOG_FILE

    for name in ("", "batteryland", "uvicorn.error", "uvicorn.access"):
        _detach_own_handlers(logging.getLogger(name))
    logging.getLogger("batteryland").setLevel(logging.NOTSET)
    logging.getLogger("uvicorn.error").setLevel(logging.NOTSET)
    logging.getLogger("uvicorn.error").propagate = True
    logging.getLogger("uvicorn.access").setLevel(logging.NOTSET)
    logging.getLogger("uvicorn.access").propagate = True
    _ACTIVE_LOG_FILE = None


def checkout_revision(root: Path | None = None) -> str:
    """Describe this checkout with git, or return ``unknown`` outside a repository."""
    directory = root or Path(__file__).resolve().parents[3]
    try:
        completed = subprocess.run(
            ["git", "describe", "--always", "--dirty", "--tags"],
            cwd=directory,
            capture_output=True,
            text=True,
            timeout=5,
        )
    except OSError, subprocess.SubprocessError:
        return "unknown"
    value = completed.stdout.strip()
    return value if completed.returncode == 0 and value else "unknown"


def provider_facts(settings: Settings, provider: TrainingProvider | None = None) -> ProviderFacts:
    """Return the selected provider's facts, or ``unknown`` when it cannot load."""
    try:
        if provider is None:
            from batteryland.providers.registry import load_provider

            provider = load_provider(settings)
        return provider.facts()
    except Exception:  # noqa: BLE001 - startup facts must not stop the backend
        from batteryland.providers.records import ProviderFacts

        return ProviderFacts(name=settings.provider, revision="unknown")


def migration_head(database: Any | None) -> str:
    """Read the applied Alembic head from an initialized database."""
    if database is None:
        return "unknown"
    try:
        with database.engine.connect() as connection:
            row = connection.exec_driver_sql("SELECT version_num FROM alembic_version").first()
    except Exception:  # noqa: BLE001 - startup facts must not stop the backend
        return "unknown"
    return str(row[0]) if row else "unknown"


def _workspace_summary(settings: Settings) -> str:
    count, size = managed_directory_statistics(StorageRoots(settings.data_dir).workspaces)
    return f"{count} workspace(s), {size} bytes"


def startup_facts(
    settings: Settings,
    database: Any | None = None,
    provider: TrainingProvider | None = None,
) -> dict[str, str]:
    """Collect the one-block deployment summary logged when a service starts."""
    log_file = _ACTIVE_LOG_FILE
    facts = provider_facts(settings, provider)
    summary = {
        "python": platform.python_version(),
        "platform": platform.platform(),
        "checkout": checkout_revision(),
        "provider": facts.revision,
        "migration head": migration_head(database),
        "data directory": str(settings.data_dir),
        "shared workspaces": _workspace_summary(settings),
        "log file": str(log_file) if log_file is not None else "(unavailable)",
    }
    reconciliation = getattr(database, "receipt_reconciliation", None)
    if reconciliation:
        summary["execution receipts"] = str(reconciliation)
    if facts.notes:
        summary["provider notes"] = " | ".join(facts.notes)
    return summary


def log_startup_facts(
    settings: Settings,
    database: Any | None = None,
    provider: TrainingProvider | None = None,
) -> None:
    """Log the startup facts block as a single record."""
    facts = startup_facts(settings, database, provider)
    body = "\n".join(f"  {key}: {value}" for key, value in facts.items())
    logging.getLogger(__name__).info("BatteryLand backend starting\n%s", body)


class FailureReporter:
    """Log an identical periodic failure once, then summarise and recover once.

    A new failure (different type or message) immediately logs its full
    traceback again.  Repeats of the same failure are summarised at most once per
    ``summary_interval``; the first successful call after a failure logs the
    recovery and its duration.
    """

    def __init__(
        self,
        logger: logging.Logger,
        label: str,
        *,
        summary_interval: float = FAILURE_SUMMARY_INTERVAL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._logger = logger
        self._label = label
        self._summary_interval = summary_interval
        self._clock = clock
        self._fingerprint: tuple[str, str] | None = None
        self._first_failure_at = 0.0
        self._last_summary_at = 0.0

    def failed(self, error: BaseException) -> None:
        fingerprint = (type(error).__name__, str(error))
        now = self._clock()
        if fingerprint != self._fingerprint:
            self._fingerprint = fingerprint
            self._first_failure_at = now
            self._last_summary_at = now
            self._logger.error(
                "%s failed: %s: %s",
                self._label,
                type(error).__name__,
                error,
                exc_info=(type(error), error, error.__traceback__),
            )
            return
        if now - self._last_summary_at >= self._summary_interval:
            self._last_summary_at = now
            self._logger.error(
                "%s has been failing for %.0f seconds with the same error: %s: %s",
                self._label,
                now - self._first_failure_at,
                type(error).__name__,
                error,
            )

    def recovered(self) -> None:
        if self._fingerprint is None:
            return
        elapsed = self._clock() - self._first_failure_at
        self._logger.info("%s recovered after %.0f seconds", self._label, elapsed)
        self._fingerprint = None

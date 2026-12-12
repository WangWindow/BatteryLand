"""Human-readable deployment checks for the BatteryLand backend."""

from __future__ import annotations

import json
import os
import socket
import sqlite3
import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from batteryland.app.config import Settings
from batteryland.common.environment import scrub_environment
from batteryland.common.errors import DomainError
from batteryland.common.storage import managed_directory_statistics
from batteryland.db.database import Database
from batteryland.db.migrations.integrity import (
    MigrationIntegrityError,
    migration_config,
    verify_migrations,
)
from batteryland.storage.roots import StorageRoots

OK = "ok"
WARNING = "warning"
FAILED = "failed"


@dataclass(frozen=True)
class Check:
    status: str
    name: str
    detail: str


def _setting_lines(settings: Settings) -> list[str]:
    origins = settings.origins

    def source(field_name: str) -> str:
        return f" [{origins.get(field_name, 'default')}]"

    roots = ", ".join(f"{alias}={path}" for alias, path in sorted(settings.source_roots.items()))
    lines = [
        "Resolved settings",
        f"  data directory: {settings.data_dir}{source('data_dir')}",
        f"  dataset roots: {roots or '(none)'}{source('source_roots')}",
        f"  training provider: {settings.provider}{source('provider')}",
        f"  provider checkout: {settings.provider_root}{source('provider_root')}",
        f"  training interpreter: {settings.training_python}{source('training_python')}",
        f"  BatteryLife root: {settings.batterylife_root or '(not configured)'}"
        f"{source('batterylife_root')}",
        f"  analysis workers: {settings.analysis_workers}{source('analysis_workers')}",
        f"  analysis wait seconds: {settings.analysis_wait_seconds}"
        f"{source('analysis_wait_seconds')}",
        f"  analysis timeout seconds: {settings.analysis_timeout_seconds}"
        f"{source('analysis_timeout_seconds')}",
        f"  analysis memory limit bytes: {settings.analysis_memory_limit_bytes}"
        f"{source('analysis_memory_limit_bytes')}",
        f"  component limit bytes: {settings.component_limit}{source('component_limit')}",
        f"  checkpoint limit bytes: {settings.checkpoint_limit}{source('checkpoint_limit')}",
        f"  catalog scan interval seconds: {settings.catalog_scan_interval_seconds}"
        f"{source('catalog_scan_interval_seconds')}",
        f"  auto index catalog: {settings.auto_index_catalog}{source('auto_index_catalog')}",
        f"  max jobs per GPU: {settings.max_jobs_per_gpu}{source('max_jobs_per_gpu')}",
        f"  min free GPU bytes: {settings.min_free_gpu_bytes}{source('min_free_gpu_bytes')}",
        f"  API address: {settings.backend_host}:{settings.backend_port}"
        f" [host {origins.get('backend_host', 'default')};"
        f" port {origins.get('backend_port', 'default')}]",
        f"  UI address (--dev only): {settings.ui_host}:{settings.ui_port}"
        f" [host {origins.get('ui_host', 'default')};"
        f" port {origins.get('ui_port', 'default')}]",
        f"  UI build: {settings.ui_dist} "
        f"({'built' if (settings.ui_dist / 'index.html').is_file() else 'not built'})"
        f"{source('ui_dist')}",
        f"  UI served by API at: http://{settings.backend_host}:{settings.backend_port}/",
        f"  validation secret: {'set' if settings.validation_secret else '(empty)'}"
        f"{source('validation_secret')}",
        f"  log level: {settings.log_level}{source('log_level')}",
        f"  log directory: {settings.log_directory}{source('log_dir')}",
        f"  log backups: {settings.log_backups}{source('log_backups')}",
        f"  export cache TTL seconds: {settings.export_ttl_seconds}{source('export_ttl_seconds')}",
        f"  export cache budget bytes: {settings.export_max_bytes}{source('export_max_bytes')}",
    ]
    return lines


def _dataset_checks(settings: Settings) -> list[Check]:
    if not settings.source_roots:
        return [Check(FAILED, "dataset roots", "no dataset root configured")]
    checks = []
    for alias, root in sorted(settings.source_roots.items()):
        name = f"dataset root {alias!r}"
        if not root.exists():
            checks.append(Check(FAILED, name, f"{root} does not exist"))
        elif not root.is_dir():
            checks.append(Check(FAILED, name, f"{root} is not a directory"))
        elif not os.access(root, os.R_OK | os.X_OK):
            checks.append(Check(FAILED, name, f"{root} is not readable"))
        else:
            checks.append(Check(OK, name, str(root)))
    return checks


def _provider_check(settings: Settings) -> Check:
    root = settings.provider_root
    if not root.exists():
        return Check(WARNING, "provider checkout", f"{root} does not exist")
    if not root.is_dir():
        return Check(WARNING, "provider checkout", f"{root} is not a directory")
    from batteryland.providers.registry import ProviderSelectionError, load_provider

    try:
        identity = load_provider(settings).identity()
    except (DomainError, OSError, ProviderSelectionError) as exc:
        message = exc.message if isinstance(exc, DomainError) else str(exc)
        return Check(FAILED, "provider identity", f"{root}: {message}")
    return Check(OK, "provider identity", f"{root} at {identity}")


_PROBE = (
    "import json\n"
    "try:\n"
    "    import torch\n"
    "except Exception as exc:\n"
    "    print(json.dumps({'torch': False, 'error': str(exc)}))\n"
    "else:\n"
    "    print(json.dumps({'torch': True, 'version': torch.__version__,"
    " 'cuda': bool(torch.cuda.is_available())}))\n"
)


def _training_check(settings: Settings) -> Check:
    python = settings.training_python
    if not python.exists():
        return Check(
            WARNING,
            "training interpreter",
            f"{python} does not exist; training features are unavailable",
        )
    if not os.access(python, os.X_OK):
        return Check(
            WARNING,
            "training interpreter",
            f"{python} is not executable; training features are unavailable",
        )
    try:
        completed = subprocess.run(
            [str(python), "-c", _PROBE],
            capture_output=True,
            text=True,
            timeout=20,
            env=scrub_environment(os.environ) | {"PYTHONDONTWRITEBYTECODE": "1"},
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return Check(WARNING, "training interpreter", f"{python}: {exc}")
    try:
        payload: dict[str, Any] = json.loads(completed.stdout.strip().splitlines()[-1])
    except ValueError, IndexError:
        return Check(
            WARNING,
            "training interpreter",
            f"{python} could not report its torch/CUDA state",
        )
    if not payload.get("torch"):
        return Check(
            WARNING,
            "training interpreter",
            f"{python} exists but cannot import torch: {payload.get('error', 'unknown error')}",
        )
    if not payload.get("cuda"):
        return Check(
            WARNING,
            "training interpreter",
            f"torch {payload.get('version')} is installed but CUDA is not visible",
        )
    return Check(
        OK,
        "training interpreter",
        f"torch {payload.get('version')} with CUDA visible",
    )


def _gpu_check() -> Check:
    from batteryland.scheduler.core import ResourceSampler

    snapshot = ResourceSampler().sample()
    gpus = snapshot.gpus
    if gpus:
        return Check(OK, "GPU", f"{len(gpus)} GPU(s) visible")
    reason = snapshot.reason or "no NVIDIA GPU is visible"
    return Check(WARNING, "GPU", str(reason))


def _database_check(settings: Settings) -> Check:
    path = StorageRoots(settings.data_dir).database
    try:
        database = Database(path)
        database.initialize()
    except (MigrationIntegrityError, OSError, ValueError) as exc:
        return Check(FAILED, "database", f"{path}: {exc}")
    except Exception as exc:  # noqa: BLE001 - diagnostic must report any failure
        return Check(FAILED, "database", f"{path}: {type(exc).__name__}: {exc}")
    try:
        config = migration_config()
        with database.engine.begin() as connection:
            summary = verify_migrations(config, connection)
    finally:
        database.engine.dispose()
    return Check(
        OK,
        "database",
        f"{path} at {summary['head']}; {summary['verified']} migration checksum(s) verified",
    )


def _catalogue_root_check(settings: Settings) -> Check | None:
    """Warn when registered datasets belong to a root alias that is not configured."""
    path = StorageRoots(settings.data_dir).database
    if not path.is_file():
        return None
    try:
        raw = sqlite3.connect(f"file:{path}?mode=ro", uri=True, timeout=5)
        try:
            rows = raw.execute(
                "SELECT root_alias, COUNT(*) FROM data_sources GROUP BY root_alias"
            ).fetchall()
        finally:
            raw.close()
    except sqlite3.Error:
        return None
    stray = sorted(
        (str(alias), int(count)) for alias, count in rows if alias not in settings.source_roots
    )
    if not stray:
        return None
    listed = ", ".join(f"'{alias}' ({count})" for alias, count in stray)
    return Check(
        WARNING,
        "catalogue roots",
        f"{listed}: registered datasets use a root alias that is not configured; "
        "they stay unavailable until BATTERYLAND_SOURCE_ROOTS maps that alias to their folder",
    )


def _workspace_check(settings: Settings) -> Check:
    root = StorageRoots(settings.data_dir).workspaces
    count, size = managed_directory_statistics(root)
    if not root.exists():
        return Check(OK, "shared workspaces", f"{root} (none yet)")
    if root.is_symlink() or not root.is_dir():
        return Check(FAILED, "shared workspaces", f"{root} is not a directory")
    return Check(OK, "shared workspaces", f"{count} workspace(s), {size} bytes in {root}")


def _log_directory_check(settings: Settings) -> Check:
    path = settings.log_directory
    if path.exists():
        if not path.is_dir():
            return Check(
                WARNING,
                "log directory",
                f"{path} is not a directory; file logging will be disabled",
            )
        if not os.access(path, os.R_OK | os.W_OK | os.X_OK):
            return Check(
                WARNING,
                "log directory",
                f"{path} is not writable; file logging will be disabled",
            )
        return Check(OK, "log directory", f"{path} (writable)")
    parent = path
    while not parent.exists() and parent != parent.parent:
        parent = parent.parent
    if parent.is_dir() and os.access(parent, os.W_OK | os.X_OK):
        return Check(OK, "log directory", f"{path} (writable, does not exist yet)")
    return Check(
        WARNING,
        "log directory",
        f"{path} is not writable; file logging will be disabled",
    )


def _storage_check(settings: Settings) -> Check:
    """Summarise the read-only storage report as one doctor line."""
    from batteryland.storage.report import build_report

    try:
        report = build_report(settings.data_dir)
    except (OSError, ValueError) as exc:
        return Check(WARNING, "storage", f"{settings.data_dir}: report failed ({exc})")
    counts = report.warning_counts()
    if not counts:
        return Check(
            OK,
            "storage",
            f"{len(report.roots)} registered root(s); no drift warnings",
        )
    listed = ", ".join(f"{kind} {count}" for kind, count in counts.items())
    return Check(WARNING, "storage", f"{sum(counts.values())} warning(s): {listed}")


def _ui_build_check(settings: Settings) -> Check:
    entry = settings.ui_dist / "index.html"
    address = f"http://{settings.backend_host}:{settings.backend_port}/"
    if entry.is_file():
        return Check(OK, "UI build", f"{settings.ui_dist} is built; served at {address}")
    return Check(
        WARNING,
        "UI build",
        f"{settings.ui_dist} is not built; run ./scripts/run.sh to build it; "
        f"served at {address} once built",
    )


def _port_check(name: str, host: str, port: int) -> Check:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            listener.bind((host, port))
    except OSError as exc:
        return Check(FAILED, name, f"{host}:{port} is not free ({exc.strerror or exc})")
    return Check(OK, name, f"{host}:{port} is free")


def collect_checks(settings: Settings) -> list[Check]:
    return [
        *_dataset_checks(settings),
        _provider_check(settings),
        _training_check(settings),
        _gpu_check(),
        _database_check(settings),
        *([check] if (check := _catalogue_root_check(settings)) is not None else []),
        _workspace_check(settings),
        _log_directory_check(settings),
        _storage_check(settings),
        _ui_build_check(settings),
        _port_check("API port", settings.backend_host, settings.backend_port),
        _port_check("UI port", settings.ui_host, settings.ui_port),
    ]


def run_doctor(
    settings: Settings,
    *,
    echo: Callable[[str], Any] = print,
) -> int:
    """Print resolved settings and checks; return the process exit status."""
    for line in _setting_lines(settings):
        echo(line)
    echo("")
    checks = collect_checks(settings)
    for check in checks:
        echo(f"  {check.status:<7} {check.name}: {check.detail}")
    failed = sum(check.status == FAILED for check in checks)
    warnings = sum(check.status == WARNING for check in checks)
    echo("")
    echo(f"{len(checks) - failed - warnings} ok, {warnings} warning(s), {failed} failed")
    return 1 if failed else 0

"""Deployment settings resolved from defaults, ``.env`` and ``BATTERYLAND_*`` vars."""

from __future__ import annotations

import json
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from pathlib import Path

from batteryland.app.env_file import env_file_path, load_env_file
from batteryland.storage.roots import StorageRoots

DEFAULT_PROVIDER_ROOT = Path(__file__).resolve().parents[2] / "deeplatform"
DEFAULT_TRAINING_PYTHON = Path(__file__).resolve().parents[3] / ".venv-training/bin/python"
DEFAULT_UI_DIST = Path(__file__).resolve().parents[3] / "src/batteryland_ui/dist"
DEFAULT_SOURCE_ROOT = Path("/data/BatteryLife_Processed")
DEFAULT_SOURCE_ALIAS = "battery_life"
DEFAULT_ANALYSIS_WORKERS = 4
MIN_ANALYSIS_WORKERS = 1
MAX_ANALYSIS_WORKERS = 16
DEFAULT_MAX_JOBS_PER_GPU = 1
DEFAULT_MIN_FREE_GPU_BYTES = 2 * 1024**3
DEFAULT_CATALOG_SCAN_INTERVAL_SECONDS = 120
MIN_CATALOG_SCAN_INTERVAL_SECONDS = 15
DEFAULT_BACKEND_HOST = "127.0.0.1"
DEFAULT_BACKEND_PORT = 8000
DEFAULT_UI_HOST = "0.0.0.0"
DEFAULT_UI_PORT = 5173
DEFAULT_FEDERATED_SERVER_HOST = "127.0.0.1"
DEFAULT_FEDERATED_SERVER_PORT = 8317
DEFAULT_LOG_LEVEL = "INFO"
DEFAULT_LOG_BACKUPS = 5
DEFAULT_PROVIDER = "deeplatform"
DEFAULT_EXPORT_TTL_SECONDS = 7 * 24 * 60 * 60
DEFAULT_EXPORT_MAX_BYTES = 2 * 1024**3
MIN_LOG_BACKUPS = 0
MAX_LOG_BACKUPS = 50
LOG_LEVELS = frozenset({"DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"})

_ENV_PREFIX = "BATTERYLAND_"
_SOURCE_ROOTS_VARIABLE = "BATTERYLAND_SOURCE_ROOTS"
_DATASET_ROOTS_VARIABLE = "BATTERYLAND_DATASET_ROOTS"


class SettingsError(ValueError):
    """An environment variable cannot be turned into a valid setting."""


def clamp_analysis_workers(value: int) -> int:
    """Keep a caller-supplied analysis pool within the documented 1..16 range."""
    return max(MIN_ANALYSIS_WORKERS, min(MAX_ANALYSIS_WORKERS, value))


def _env_name(field_name: str) -> str:
    return f"{_ENV_PREFIX}{field_name.upper()}"


def _present(values: Mapping[str, str], name: str) -> bool:
    value = values.get(name)
    return value is not None and value.strip() != ""


def _resolved_environment() -> tuple[dict[str, str], dict[str, str]]:
    """Return merged values (real environment wins) and the raw file values."""
    file_values = {key: value for key, value in load_env_file().items() if value.strip() != ""}
    environment = {key: value for key, value in os.environ.items() if value.strip() != ""}
    return file_values | environment, file_values


def _raw(values: Mapping[str, str], field_name: str) -> str | None:
    value = values.get(_env_name(field_name))
    return value if value is not None and value.strip() != "" else None


def _int(
    values: Mapping[str, str],
    field_name: str,
    default: int,
    minimum: int,
    maximum: int | None = None,
) -> int:
    name = _env_name(field_name)
    raw = _raw(values, field_name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        raise SettingsError(f"{name} must be an integer; got {raw!r}") from None
    if value < minimum or (maximum is not None and value > maximum):
        bound = f"between {minimum} and {maximum}" if maximum is not None else f">= {minimum}"
        raise SettingsError(f"{name} must be an integer {bound}; got {raw!r}")
    return value


def _float(values: Mapping[str, str], field_name: str, default: float) -> float:
    name = _env_name(field_name)
    raw = _raw(values, field_name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError:
        raise SettingsError(f"{name} must be a number; got {raw!r}") from None
    if value <= 0:
        raise SettingsError(f"{name} must be greater than 0; got {raw!r}")
    return value


def _bool(values: Mapping[str, str], field_name: str, default: bool) -> bool:
    name = _env_name(field_name)
    raw = _raw(values, field_name)
    if raw is None:
        return default
    normalized = raw.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise SettingsError(f"{name} must be one of 1, 0, true, false, yes, no, on, off; got {raw!r}")


def _text(values: Mapping[str, str], field_name: str, default: str) -> str:
    raw = _raw(values, field_name)
    return raw.strip() if raw is not None else default


def _absolute(value: Path, *, base: Path | None = None, keep_symlink: bool = False) -> Path:
    expanded = Path(os.path.expanduser(str(value)))
    if not expanded.is_absolute() and base is not None:
        expanded = base / expanded
    # An interpreter is normally a virtualenv symlink; resolving it would bypass the
    # environment's pyvenv.cfg, so that one path is only made absolute.
    return Path(os.path.abspath(expanded)) if keep_symlink else expanded.resolve()


def _path(
    values: Mapping[str, str],
    field_name: str,
    default: Path,
    *,
    base: Path,
    keep_symlink: bool = False,
) -> Path:
    raw = _raw(values, field_name)
    return _absolute(
        Path(raw) if raw is not None else default, base=base, keep_symlink=keep_symlink
    )


def _optional_path(values: Mapping[str, str], field_name: str, *, base: Path) -> Path | None:
    raw = _raw(values, field_name)
    return _absolute(Path(raw), base=base) if raw is not None else None


def _parse_json_roots(raw: str, name: str, *, base: Path) -> dict[str, Path]:
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        raise SettingsError(
            f"{name} must be a JSON object mapping aliases to directory paths; got {raw!r}"
        ) from None
    if not isinstance(payload, dict):
        raise SettingsError(
            f"{name} must be a JSON object mapping aliases to directory paths; got {raw!r}"
        )
    roots: dict[str, Path] = {}
    for alias, value in payload.items():
        if not isinstance(alias, str) or not alias.strip() or not isinstance(value, str):
            raise SettingsError(
                f"{name} must map non-empty string aliases to directory paths; "
                f"got {alias!r}: {value!r}"
            )
        if not value.strip():
            raise SettingsError(f"{name} has an empty path for alias {alias!r}")
        roots[alias] = _absolute(Path(value), base=base)
    return roots


def _parse_dataset_roots(raw: str, name: str, *, base: Path) -> dict[str, Path]:
    roots: dict[str, Path] = {}
    for item in raw.split(","):
        candidate = item.strip()
        if not candidate:
            continue
        path = _absolute(Path(candidate), base=base)
        # The documented default root keeps its historical alias, so a catalogue
        # registered before this variable existed stays linked when the root is
        # listed by path.
        alias = DEFAULT_SOURCE_ALIAS if path == DEFAULT_SOURCE_ROOT else (path.name or "dataset")
        if alias in roots and roots[alias] != path:
            index = 2
            while f"{alias}_{index}" in roots:
                index += 1
            alias = f"{alias}_{index}"
        roots[alias] = path
    if not roots:
        raise SettingsError(f"{name} must list at least one directory path")
    return roots


def _source_roots(
    values: Mapping[str, str],
    file_values: Mapping[str, str],
    origins: dict[str, str],
    *,
    environment_base: Path,
    file_base: Path,
) -> dict[str, Path]:
    for name, parser in (
        (_SOURCE_ROOTS_VARIABLE, _parse_json_roots),
        (_DATASET_ROOTS_VARIABLE, _parse_dataset_roots),
    ):
        if _present(os.environ, name):
            origins["source_roots"] = f"environment ({name})"
            return parser(values[name], name, base=environment_base)
    for name, parser in (
        (_SOURCE_ROOTS_VARIABLE, _parse_json_roots),
        (_DATASET_ROOTS_VARIABLE, _parse_dataset_roots),
    ):
        if _present(file_values, name):
            origins["source_roots"] = f".env ({name})"
            return parser(file_values[name], name, base=file_base)
    origins["source_roots"] = "default"
    # Keep the documented default visible instead of quietly dropping it when the
    # directory is absent; ``problems`` reports the missing root at startup.
    return {DEFAULT_SOURCE_ALIAS: _absolute(DEFAULT_SOURCE_ROOT)}


def _mark_origin(
    origins: dict[str, str],
    field_name: str,
    file_values: Mapping[str, str],
    *names: str | None,
) -> None:
    candidates = names or (_env_name(field_name),)
    for name in candidates:
        if name is not None and _present(os.environ, name):
            origins[field_name] = f"environment ({name})"
            return
    for name in candidates:
        if name is not None and _present(file_values, name):
            origins[field_name] = f".env ({name})"
            return
    origins[field_name] = "default"


def _nearest_existing(path: Path) -> Path:
    candidate = path
    while not candidate.exists() and candidate != candidate.parent:
        candidate = candidate.parent
    return candidate


def _directory_problem(label: str, path: Path) -> str | None:
    if not path.exists():
        return f"{label} {path} does not exist"
    if not path.is_dir():
        return f"{label} {path} is not a directory"
    if not os.access(path, os.R_OK | os.X_OK):
        return f"{label} {path} is not readable"
    return None


def _writable_directory_problem(label: str, path: Path) -> str | None:
    if path.exists():
        if not path.is_dir():
            return f"{label} {path} is not a directory"
        if not os.access(path, os.R_OK | os.W_OK | os.X_OK):
            return f"{label} {path} is not readable and writable"
        return None
    parent = _nearest_existing(path)
    if not parent.is_dir() or not os.access(parent, os.W_OK | os.X_OK):
        return f"{label} {path} cannot be created because {parent} is not writable"
    return None


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    source_roots: dict[str, Path] = field(default_factory=dict)
    provider: str = DEFAULT_PROVIDER
    provider_root: Path = DEFAULT_PROVIDER_ROOT
    training_python: Path = DEFAULT_TRAINING_PYTHON
    batterylife_root: Path | None = None
    component_limit: int = 1024 * 1024
    checkpoint_limit: int = 1024 * 1024 * 1024
    validation_secret: str = ""
    auto_index_catalog: bool = False
    catalog_scan_interval_seconds: int = DEFAULT_CATALOG_SCAN_INTERVAL_SECONDS
    analysis_wait_seconds: float = 20.0
    analysis_timeout_seconds: float = 900.0
    analysis_memory_limit_bytes: int = 8 * 1024**3
    analysis_workers: int = DEFAULT_ANALYSIS_WORKERS
    max_jobs_per_gpu: int = DEFAULT_MAX_JOBS_PER_GPU
    min_free_gpu_bytes: int = DEFAULT_MIN_FREE_GPU_BYTES
    backend_host: str = DEFAULT_BACKEND_HOST
    backend_port: int = DEFAULT_BACKEND_PORT
    ui_host: str = DEFAULT_UI_HOST
    ui_port: int = DEFAULT_UI_PORT
    federated_server_host: str = DEFAULT_FEDERATED_SERVER_HOST
    federated_server_port: int = DEFAULT_FEDERATED_SERVER_PORT
    ui_dist: Path = DEFAULT_UI_DIST
    log_level: str = DEFAULT_LOG_LEVEL
    log_dir: Path | None = None
    log_backups: int = DEFAULT_LOG_BACKUPS
    export_ttl_seconds: int = DEFAULT_EXPORT_TTL_SECONDS
    export_max_bytes: int = DEFAULT_EXPORT_MAX_BYTES
    origins: dict[str, str] = field(default_factory=dict, compare=False, repr=False)

    @property
    def log_directory(self) -> Path:
        """The effective log directory; defaults to ``<data_dir>/logs``."""
        return self.log_dir if self.log_dir is not None else StorageRoots(self.data_dir).logs

    def __post_init__(self) -> None:
        if not self.provider.strip():
            raise SettingsError(f"{_env_name('provider')} must not be empty")
        object.__setattr__(self, "provider", self.provider.strip())
        normalized_level = self.log_level.strip().upper()
        if normalized_level not in LOG_LEVELS:
            raise SettingsError(
                f"{_env_name('log_level')} must be one of "
                f"{', '.join(sorted(LOG_LEVELS))}; got {self.log_level!r}"
            )
        object.__setattr__(self, "log_level", normalized_level)
        if not MIN_LOG_BACKUPS <= self.log_backups <= MAX_LOG_BACKUPS:
            raise SettingsError(
                f"{_env_name('log_backups')} must be between "
                f"{MIN_LOG_BACKUPS} and {MAX_LOG_BACKUPS}; got {self.log_backups}"
            )
        if not MIN_ANALYSIS_WORKERS <= self.analysis_workers <= MAX_ANALYSIS_WORKERS:
            raise SettingsError(
                "analysis_workers must be between "
                f"{MIN_ANALYSIS_WORKERS} and {MAX_ANALYSIS_WORKERS}; got {self.analysis_workers}"
            )
        if self.max_jobs_per_gpu < 1:
            raise SettingsError(f"max_jobs_per_gpu must be >= 1; got {self.max_jobs_per_gpu}")
        if self.min_free_gpu_bytes < 0:
            raise SettingsError(f"min_free_gpu_bytes must be >= 0; got {self.min_free_gpu_bytes}")
        if self.catalog_scan_interval_seconds < MIN_CATALOG_SCAN_INTERVAL_SECONDS:
            raise SettingsError(
                "catalog_scan_interval_seconds must be >= "
                f"{MIN_CATALOG_SCAN_INTERVAL_SECONDS}; got {self.catalog_scan_interval_seconds}"
            )
        if self.component_limit < 1:
            raise SettingsError(f"component_limit must be >= 1; got {self.component_limit}")
        if self.checkpoint_limit < 1:
            raise SettingsError(f"checkpoint_limit must be >= 1; got {self.checkpoint_limit}")
        if self.analysis_wait_seconds <= 0:
            raise SettingsError(
                f"analysis_wait_seconds must be greater than 0; got {self.analysis_wait_seconds}"
            )
        if self.analysis_timeout_seconds <= 0:
            raise SettingsError(
                "analysis_timeout_seconds must be greater than 0; "
                f"got {self.analysis_timeout_seconds}"
            )
        if self.analysis_memory_limit_bytes <= 0:
            raise SettingsError(
                "analysis_memory_limit_bytes must be greater than 0; "
                f"got {self.analysis_memory_limit_bytes}"
            )
        if self.export_ttl_seconds < 0:
            raise SettingsError(f"export_ttl_seconds must be >= 0; got {self.export_ttl_seconds}")
        if self.export_max_bytes < 0:
            raise SettingsError(f"export_max_bytes must be >= 0; got {self.export_max_bytes}")
        for field_name in ("backend_port", "ui_port", "federated_server_port"):
            port = getattr(self, field_name)
            if not 1 <= port <= 65535:
                raise SettingsError(f"{field_name} must be between 1 and 65535; got {port}")

    @classmethod
    def from_env(cls, data_dir: Path | None = None) -> Settings:
        values, file_values = _resolved_environment()
        origins: dict[str, str] = {}
        environment_base = Path.cwd()
        file_base = env_file_path().parent

        def path_base(field_name: str) -> Path:
            name = _env_name(field_name)
            return environment_base if _present(os.environ, name) else file_base

        selected_data_dir = (
            _absolute(Path(data_dir), base=environment_base)
            if data_dir is not None
            else _path(values, "data_dir", Path("var"), base=path_base("data_dir"))
        )
        if data_dir is not None:
            origins["data_dir"] = "argument (--data-dir)"
        else:
            _mark_origin(origins, "data_dir", file_values)
        for field_name in (
            "provider",
            "provider_root",
            "training_python",
            "batterylife_root",
            "component_limit",
            "checkpoint_limit",
            "validation_secret",
            "auto_index_catalog",
            "catalog_scan_interval_seconds",
            "analysis_wait_seconds",
            "analysis_timeout_seconds",
            "analysis_memory_limit_bytes",
            "analysis_workers",
            "max_jobs_per_gpu",
            "min_free_gpu_bytes",
            "backend_host",
            "backend_port",
            "ui_host",
            "ui_port",
            "federated_server_host",
            "federated_server_port",
            "ui_dist",
            "log_level",
            "log_dir",
            "log_backups",
            "export_ttl_seconds",
            "export_max_bytes",
        ):
            _mark_origin(origins, field_name, file_values)
        roots = _source_roots(
            values,
            file_values,
            origins,
            environment_base=environment_base,
            file_base=file_base,
        )
        return cls(
            data_dir=selected_data_dir,
            source_roots=roots,
            provider=_text(values, "provider", DEFAULT_PROVIDER),
            # Keep a symlinked provider checkout pointing at its real location; the
            # default lives inside this tree and may itself be a link.
            provider_root=_path(
                values,
                "provider_root",
                DEFAULT_PROVIDER_ROOT,
                base=path_base("provider_root"),
                keep_symlink=True,
            ),
            training_python=_path(
                values,
                "training_python",
                DEFAULT_TRAINING_PYTHON,
                base=path_base("training_python"),
                keep_symlink=True,
            ),
            batterylife_root=_optional_path(
                values, "batterylife_root", base=path_base("batterylife_root")
            ),
            component_limit=_int(values, "component_limit", 1024 * 1024, 1),
            checkpoint_limit=_int(values, "checkpoint_limit", 1024 * 1024 * 1024, 1),
            validation_secret=values.get(_env_name("validation_secret"), ""),
            auto_index_catalog=_bool(values, "auto_index_catalog", True),
            catalog_scan_interval_seconds=_int(
                values,
                "catalog_scan_interval_seconds",
                DEFAULT_CATALOG_SCAN_INTERVAL_SECONDS,
                MIN_CATALOG_SCAN_INTERVAL_SECONDS,
            ),
            analysis_wait_seconds=_float(values, "analysis_wait_seconds", 20.0),
            analysis_timeout_seconds=_float(values, "analysis_timeout_seconds", 900.0),
            analysis_memory_limit_bytes=_int(values, "analysis_memory_limit_bytes", 8 * 1024**3, 1),
            analysis_workers=_int(
                values,
                "analysis_workers",
                DEFAULT_ANALYSIS_WORKERS,
                MIN_ANALYSIS_WORKERS,
                MAX_ANALYSIS_WORKERS,
            ),
            max_jobs_per_gpu=_int(values, "max_jobs_per_gpu", DEFAULT_MAX_JOBS_PER_GPU, 1),
            min_free_gpu_bytes=_int(values, "min_free_gpu_bytes", DEFAULT_MIN_FREE_GPU_BYTES, 0),
            backend_host=_text(values, "backend_host", DEFAULT_BACKEND_HOST),
            backend_port=_int(values, "backend_port", DEFAULT_BACKEND_PORT, 1, 65535),
            ui_host=_text(values, "ui_host", DEFAULT_UI_HOST),
            ui_port=_int(values, "ui_port", DEFAULT_UI_PORT, 1, 65535),
            federated_server_host=_text(
                values, "federated_server_host", DEFAULT_FEDERATED_SERVER_HOST
            ),
            federated_server_port=_int(
                values,
                "federated_server_port",
                DEFAULT_FEDERATED_SERVER_PORT,
                1,
                65535,
            ),
            ui_dist=_path(values, "ui_dist", DEFAULT_UI_DIST, base=path_base("ui_dist")),
            log_level=_text(values, "log_level", DEFAULT_LOG_LEVEL),
            log_dir=_optional_path(values, "log_dir", base=path_base("log_dir")),
            log_backups=_int(
                values,
                "log_backups",
                DEFAULT_LOG_BACKUPS,
                MIN_LOG_BACKUPS,
                MAX_LOG_BACKUPS,
            ),
            export_ttl_seconds=_int(values, "export_ttl_seconds", DEFAULT_EXPORT_TTL_SECONDS, 0),
            export_max_bytes=_int(values, "export_max_bytes", DEFAULT_EXPORT_MAX_BYTES, 0),
            origins=origins,
        )

    def fatal_problems(self) -> list[str]:
        """Issues that must stop the launcher before services start.

        The API itself is deliberately more tolerant (it only logs these), but the
        launcher refuses to start with a wrong or missing dataset location so an
        operator cannot run against data that is silently absent.
        """
        issues: list[str] = []
        data_problem = _writable_directory_problem("data directory", self.data_dir)
        if data_problem is not None:
            issues.append(data_problem)
        if not self.source_roots:
            issues.append(
                "no dataset root configured; set "
                f"{_DATASET_ROOTS_VARIABLE} or {_SOURCE_ROOTS_VARIABLE}"
            )
        else:
            for alias, root in sorted(self.source_roots.items()):
                problem = _directory_problem(f"dataset root {alias!r}", root)
                if problem is not None:
                    issues.append(problem)
        return issues

    def problems(self) -> list[str]:
        """Return every human-readable deployment issue that should be surfaced."""
        issues = self.fatal_problems()
        if not self.provider_root.exists():
            issues.append(
                f"provider checkout {self.provider_root} does not exist; "
                "component and training features will be unavailable"
            )
        elif not self.provider_root.is_dir():
            issues.append(f"provider checkout {self.provider_root} is not a directory")
        if not self.training_python.exists():
            issues.append(
                f"training interpreter {self.training_python} does not exist; "
                "training features will be unavailable"
            )
        elif not os.access(self.training_python, os.X_OK):
            issues.append(
                f"training interpreter {self.training_python} is not executable; "
                "training features will be unavailable"
            )
        return issues

"""Registry of the filesystem roots BatteryLand manages under its data directory.

The registry is the single list of top-level storage locations and the small
path helpers that several modules currently recompute themselves.  It is
intentionally pure: constructing it never touches the filesystem, so a report,
the doctor, cleanup policies and the dry-run migration can share one description
of the layout.  Application modules take every computed location below the data
directory from :class:`StorageRoots` instead of joining literals themselves.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Literal

from batteryland.common.errors import DomainError
from batteryland.common.storage import experiment_directory

Purpose = Literal["state", "blob", "derived", "cache", "logs", "runtime", "scratch"]

# The container above the registered training cache and runtime roots.
TRAINING_DIRECTORY = "training"
# Name of the marker the provider writes next to revision-scoped runtimes.
RUNTIME_MARKER_NAME = ".batteryland-active-runtime"


@dataclass(frozen=True)
class StorageRoot:
    """One managed location below the data directory.

    Attributes:
        name: Stable identifier used by reports and future pruning rules.
        key: Data-directory-relative POSIX path.  A key names a directory or a
            single file (the database and its side files are roots too).
        purpose: What kind of data the root holds.
        description: One line an operator can read in a report.
        reserved: True for a documented future root that no code writes yet.
        kind: Whether the location is a directory or a single file.
    """

    name: str
    key: str
    purpose: Purpose
    description: str
    reserved: bool = False
    kind: Literal["directory", "file"] = "directory"

    def path(self, data_dir: Path) -> Path:
        """Compute the absolute path of this root below ``data_dir``."""
        return data_dir.joinpath(*PurePosixPath(self.key).parts)


ROOTS: tuple[StorageRoot, ...] = (
    StorageRoot(
        "database",
        "platform.sqlite",
        "state",
        "SQLite metadata, documents and state; its WAL and shared-memory files are side roots.",
        kind="file",
    ),
    StorageRoot(
        "database_wal",
        "platform.sqlite-wal",
        "state",
        "SQLite write-ahead log; transient while a connection is writing.",
        kind="file",
    ),
    StorageRoot(
        "database_shm",
        "platform.sqlite-shm",
        "state",
        "SQLite shared-memory index for the WAL; transient while a connection is open.",
        kind="file",
    ),
    StorageRoot(
        "validation_secret",
        ".validation-secret",
        "runtime",
        "HMAC key that signs validation receipts.",
        kind="file",
    ),
    StorageRoot(
        "backend_lock",
        ".backend.lock",
        "runtime",
        "Lease file that keeps one backend responsible for a data directory.",
        kind="file",
    ),
    StorageRoot(
        "service_token",
        ".service-token",
        "runtime",
        "Token written by the run script; the backend currently has no reader for it.",
        kind="file",
    ),
    StorageRoot(
        "backups",
        "backups",
        "state",
        "Consistent database snapshots taken before a migration.",
    ),
    StorageRoot("logs", "logs", "logs", "Rotating backend log files."),
    StorageRoot(
        "scheduler",
        "scheduler",
        "runtime",
        "Scheduler node identity and short-lived lease files.",
    ),
    StorageRoot(
        "federated_server",
        "federated-server",
        "blob",
        "Rooms and result artefacts written by the local federated server.",
    ),
    StorageRoot(
        "cache",
        "cache",
        "cache",
        "Fingerprint LRU cache; provider caches live under training/cache.",
    ),
    StorageRoot(
        "experiments",
        "experiments",
        "blob",
        "Experiment input snapshots and provider-written run output.",
    ),
    StorageRoot(
        "workspaces",
        "workspaces",
        "derived",
        "Read-only data workspaces shared by experiments that use the same split.",
    ),
    StorageRoot(
        "checkpoints",
        "checkpoints",
        "blob",
        "Managed checkpoint bundles: weights and optional label scalers.",
    ),
    StorageRoot(
        "uploads",
        "uploads",
        "blob",
        "Staged upload files before a service registers them.",
    ),
    StorageRoot(
        "exports",
        "exports",
        "derived",
        "Cached ONNX export archives, evicted by age and total size.",
    ),
    StorageRoot(
        "domain_shift_features",
        "domain-shift/features",
        "cache",
        "Extracted cycle features used by domain-shift analysis.",
    ),
    StorageRoot(
        "domain_shift_model_features",
        "domain-shift/model-features",
        "cache",
        "Model feature frames used by single-model and multi-model analysis.",
    ),
    StorageRoot(
        "training_cache",
        "training/cache",
        "cache",
        "Caches written by the training interpreter (matplotlib, XQ and provider data).",
    ),
    StorageRoot(
        "training_plugins",
        "training/plugins",
        "runtime",
        "Seeded provider runtimes, one directory per provider revision.",
    ),
    StorageRoot(
        "analysis_tasks",
        "analysis/tasks",
        "scratch",
        "Transient request and response files for battery-analysis workers.",
    ),
    StorageRoot(
        "bundles",
        "bundles",
        "blob",
        "预留目录；当前功能不使用。",
        reserved=True,
    ),
)

ROOT_NAMES: tuple[str, ...] = tuple(root.name for root in ROOTS)
_ROOT_BY_NAME = {root.name: root for root in ROOTS}

_EXPORT_NAME = re.compile(r"[^A-Za-z0-9._-]+")
_EXPORT_TOKEN = re.compile(r"[A-Za-z0-9._-]+")


def root_by_name(name: str) -> StorageRoot:
    """Return one registered root or raise ``KeyError``."""
    return _ROOT_BY_NAME[name]


@dataclass(frozen=True)
class StorageRoots:
    """Path helpers for one data directory.

    Args:
        data_dir: Backend data directory.  Callers that already resolved their
            settings may pass the resolved path.
        experiments_root: Managed experiments directory when a caller resolves
            it separately from ``data_dir / "experiments"``.
    """

    data_dir: Path
    experiments_root: Path | None = None

    def path(self, name: str) -> Path:
        return root_by_name(name).path(self.data_dir)

    @property
    def database(self) -> Path:
        return self.path("database")

    @property
    def database_wal(self) -> Path:
        return self.path("database_wal")

    @property
    def database_shm(self) -> Path:
        return self.path("database_shm")

    @property
    def backups(self) -> Path:
        return self.path("backups")

    @property
    def logs(self) -> Path:
        return self.path("logs")

    @property
    def scheduler(self) -> Path:
        return self.path("scheduler")

    @property
    def federated_server(self) -> Path:
        return self.path("federated_server")

    @property
    def scheduler_node_id(self) -> Path:
        return self.scheduler / "node-id"

    @property
    def cache(self) -> Path:
        return self.path("cache")

    @property
    def fingerprint_cache(self) -> Path:
        """The persisted LRU of source-file fingerprints."""
        return self.cache / "fingerprints.json"

    @property
    def experiments(self) -> Path:
        return (
            self.experiments_root if self.experiments_root is not None else self.path("experiments")
        )

    @property
    def checkpoints(self) -> Path:
        return self.path("checkpoints")

    @property
    def exports(self) -> Path:
        return self.path("exports")

    @property
    def workspaces(self) -> Path:
        return self.path("workspaces")

    @property
    def legacy_inputs(self) -> Path:
        """The pre-relayout receipt directory ``inputs/<experiment>``, if present."""
        return self.data_dir / "inputs"

    @property
    def uploads(self) -> Path:
        return self.path("uploads")

    @property
    def bundles(self) -> Path:
        return self.path("bundles")

    @property
    def training(self) -> Path:
        """The container of the training cache and runtime roots."""
        return self.data_dir / TRAINING_DIRECTORY

    @property
    def training_cache(self) -> Path:
        return self.path("training_cache")

    @property
    def training_plugins(self) -> Path:
        return self.path("training_plugins")

    @property
    def analysis_tasks(self) -> Path:
        return self.path("analysis_tasks")

    @property
    def domain_shift_features(self) -> Path:
        return self.path("domain_shift_features")

    @property
    def domain_shift_model_features(self) -> Path:
        return self.path("domain_shift_model_features")

    @property
    def runtime_marker(self) -> Path:
        """The provider's marker naming the active revision-scoped runtime."""
        return self.training_plugins / RUNTIME_MARKER_NAME

    def plugin_runtime(self, revision: str) -> Path:
        """Return one revision-scoped provider runtime directory."""
        _check_component(revision, "Provider revision")
        return self.training_plugins / revision

    def provider_cache(self, name: str) -> Path:
        """Return one provider cache directory below ``training/cache``."""
        _check_component(name, "Provider cache name")
        return self.training_cache / name

    def domain_shift_model_feature(self, cache_key: str) -> Path:
        """Return the feature-frame cache directory for one model specification."""
        _check_component(cache_key, "Feature cache key")
        return self.domain_shift_model_features / cache_key

    def experiment(self, identity: str) -> Path:
        """Return one experiment directory using the managed-identity rules."""
        return experiment_directory(self.experiments, identity)

    def inputs(self, identity: str) -> Path:
        """Return the frozen input directory of one experiment."""
        return self.experiment(identity) / "inputs"

    def input_file(self, identity: str, filename: str) -> Path:
        """Return one file in a frozen input directory."""
        _check_component(filename, "Execution input name")
        return self.inputs(identity) / filename

    def pretrain(self, identity: str) -> Path:
        """Return the per-execution checkpoint materialization directory."""
        return self.inputs(identity) / "pretrain"

    def runs(self, identity: str) -> Path:
        """Return the directory holding every provider-written run of an experiment."""
        return self.experiment(identity) / "runs"

    def run(self, identity: str, run_name: str) -> Path:
        """Return one provider-written run directory below an experiment."""
        _check_component(run_name, "Run directory name")
        return self.runs(identity) / run_name

    def data_pool(self, identity: str) -> Path:
        """Return the legacy per-experiment data pool directory."""
        return self.experiment(identity) / "data-pool"

    def experiment_workspace(self, identity: str) -> Path:
        """Return the legacy per-experiment workspace directory."""
        return self.experiment(identity) / "workspace"

    def checkpoint(self, identity: str) -> Path:
        """Return one checkpoint bundle directory."""
        _check_component(identity, "Checkpoint identity")
        return self.checkpoints / identity

    def upload(self, identity: str, filename: str) -> Path:
        """Return the staged path of one uploaded file."""
        _check_component(identity, "Upload identity")
        _check_component(filename, "Upload file name")
        return self.uploads / identity / filename

    def export_file(self, filename: str) -> Path:
        """Return one export archive by its final file name."""
        _check_component(filename, "Export file name")
        return self.exports / filename

    def export_archive(self, experiment_name: str, precision: str, digest: str) -> Path:
        """Return the archive path the export service builds for these inputs."""
        if not _EXPORT_TOKEN.fullmatch(precision):
            raise DomainError("invalid_input", "Export precision is invalid")
        if not _EXPORT_TOKEN.fullmatch(digest):
            raise DomainError("invalid_input", "Export digest is invalid")
        safe = _EXPORT_NAME.sub("-", experiment_name).strip("-._")[:60] or "model"
        return self.export_file(f"{safe}-{precision}-{digest}.zip")

    def workspace(self, fingerprint: str) -> Path:
        """Return the shared workspace directory named by a fingerprint."""
        _check_component(fingerprint, "Workspace fingerprint")
        return self.workspaces / fingerprint


def _check_component(value: str, label: str) -> None:
    if (
        not isinstance(value, str)
        or not value
        or value in {".", ".."}
        or "\x00" in value
        or "/" in value
        or "\\" in value
        or Path(value).name != value
    ):
        raise DomainError("invalid_input", f"{label} is invalid")

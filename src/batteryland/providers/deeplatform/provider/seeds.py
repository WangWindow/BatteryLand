"""Initialise the revision-scoped provider runtime and refresh its local seeds."""

import fcntl
import hashlib
import json
import os
import shutil
import tempfile
import threading
from collections.abc import Callable
from pathlib import Path
from typing import cast

from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform.provider.spec import (
    DATA_FOLDERS,
    LOCAL_SEEDS,
    RUNTIME_PACKAGES,
    SEED_DIRECTORY,
    UPLOADED_SOURCE_ROOT,
)
from batteryland.providers.deeplatform.provider_manifest import LOCAL_SEED_OVERRIDES

_MANIFEST = ".batteryland-runtime.json"
_LOCK = ".batteryland-runtime.lock"
_ACTIVE = ".batteryland-active-runtime"
_UPLOADED = UPLOADED_SOURCE_ROOT


def runtime_directory(root: Path, provider_commit: str) -> Path:
    """Return the revision-scoped runtime root below the plugins directory."""
    if (
        not provider_commit
        or provider_commit in {".", ".."}
        or Path(provider_commit).name != provider_commit
    ):
        raise DomainError("invalid_input", "Provider revision is not usable as a runtime name")
    return root / provider_commit


def _publish(source: Path, destination: Path) -> dict[str, str]:
    destination.parent.mkdir(parents=True, exist_ok=True)
    source_hash = hashlib.sha256(source.read_bytes()).hexdigest()
    if destination.exists() or destination.is_symlink():
        return {"path": str(destination), "sha256": source_hash, "status": "preserved"}

    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as stream:
            temporary = Path(stream.name)
            with source.open("rb") as content:
                shutil.copyfileobj(content, stream)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.chmod(0o644)
        try:
            os.link(temporary, destination)
            status = "copied"
        except FileExistsError:
            status = "preserved"
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    return {"path": str(destination), "sha256": source_hash, "status": status}


def _publish_bytes(destination: Path, content: bytes) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists() or destination.is_symlink():
        return
    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.chmod(0o644)
        try:
            os.link(temporary, destination)
        except FileExistsError:
            pass
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _require_directory(path: Path, label: str) -> Path:
    if path.is_symlink():
        raise DomainError("needs_reconciliation", f"{label} is a symbolic link")
    if not path.is_dir():
        raise DomainError("needs_reconciliation", f"{label} is not a directory")
    return path


def _require_runtime_layout(runtime: Path) -> None:
    for folder in (*RUNTIME_PACKAGES, "datasets"):
        path = runtime / folder
        if path.is_symlink():
            raise DomainError(
                "needs_reconciliation", f"Runtime {folder} directory is a symbolic link"
            )


def _safe_destination(runtime: Path, relative: Path) -> Path:
    current = runtime
    for part in relative.parent.parts:
        current = current / part
        if current.is_symlink():
            raise DomainError(
                "needs_reconciliation",
                f"Runtime upload directory is a symbolic link: {relative.parent.as_posix()}",
            )
    return runtime / relative


def active_revision(root: Path) -> str | None:
    """Return the revision recorded in ``.batteryland-active-runtime``."""
    return _active_revision(root)


def prune_runtimes(
    plugins_root: Path,
    *,
    active: str,
    keep: set[str] | frozenset[str] = frozenset(),
) -> list[str]:
    """Remove revision runtimes that are neither active nor explicitly kept.

    Callers keep the revisions referenced by validated experiments and the
    previous active revision still needed for uploaded-source migration.  The
    active revision is always retained; symlinked or non-directory entries are
    never followed or removed.
    """
    retained = {active, *keep}
    if not plugins_root.is_dir() or plugins_root.is_symlink():
        return []
    removed: list[str] = []
    for entry in sorted(plugins_root.iterdir()):
        if entry.name.startswith(".") or entry.is_symlink() or not entry.is_dir():
            continue
        if entry.name in retained:
            continue
        shutil.rmtree(entry)
        removed.append(entry.name)
    return removed


def _active_revision(root: Path) -> str | None:
    marker = root / _ACTIVE
    if marker.is_symlink():
        raise DomainError("needs_reconciliation", "Active runtime marker is a symbolic link")
    try:
        value = marker.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        return None
    except OSError as exc:
        raise DomainError("needs_reconciliation", "Active runtime marker cannot be read") from exc
    if not value or Path(value).name != value or value in {".", ".."}:
        raise DomainError("needs_reconciliation", "Active runtime marker is invalid")
    return value


def _looks_like_flat_runtime(root: Path) -> bool:
    """Detect the pre-revision layout where the plugins directory was the runtime."""
    return any(
        (root / name).exists()
        for name in (_MANIFEST, "components", "task", "utils", "tools", "datasets")
    )


def _carry_source(root: Path, runtime: Path) -> Path | None:
    """Return the previously active revision that uploaded sources come from."""
    if (root / "components").is_symlink():
        raise DomainError("needs_reconciliation", "Legacy runtime components is a symbolic link")
    active = _active_revision(root)
    if active is None:
        if _looks_like_flat_runtime(root):
            raise DomainError(
                "needs_reconciliation",
                "Legacy flat training runtime layout at "
                f"{root} is not supported; runtimes live in {root}/<provider revision>. "
                f"Move uploaded sources from {root}/{_UPLOADED.as_posix()} into the "
                "revision-scoped runtime before starting the service",
            )
        return None
    if active == runtime.name:
        return None
    candidate = root / active
    if candidate.is_symlink() or not candidate.is_dir():
        raise DomainError(
            "needs_reconciliation",
            "The previous runtime revision recorded in "
            f"{_ACTIVE} is unavailable; migrate its components/uploaded sources explicitly",
        )
    return candidate


def _write_active_revision(root: Path, runtime: Path) -> None:
    if runtime.parent.resolve() != root.resolve():
        return
    marker = root / _ACTIVE
    try:
        current = marker.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        current = None
    except OSError as exc:
        raise DomainError("needs_reconciliation", "Active runtime marker cannot be read") from exc
    if current == runtime.name:
        return
    payload = runtime.name.encode("utf-8")
    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(dir=root, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.chmod(0o600)
        os.replace(temporary, marker)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _carry_uploaded_sources(source_runtime: Path, runtime: Path) -> list[dict[str, str]]:
    """Copy managed uploaded sources from the previous revision without touching it."""
    source_root = source_runtime / _UPLOADED
    if not source_root.is_dir():
        return []
    _require_directory(source_runtime, "Previous runtime root")
    _require_directory(source_runtime / "components", "Previous runtime components")
    _require_directory(source_root, "Previous uploaded component root")

    carried: list[dict[str, str]] = []
    for source in sorted(source_root.rglob("*")):
        relative = source.relative_to(source_runtime)
        if any(part.startswith((".", "__pycache__")) for part in relative.parts):
            continue
        if source.is_symlink():
            raise DomainError(
                "needs_reconciliation",
                f"Previous uploaded component is a symbolic link: {relative.as_posix()}",
            )
        if source.is_dir():
            continue
        if not source.is_file():
            raise DomainError(
                "needs_reconciliation",
                f"Previous uploaded component is not a regular file: {relative.as_posix()}",
            )
        if source.suffix != ".py" or source.name.startswith("_"):
            continue

        content = source.read_bytes()
        digest = hashlib.sha256(content).hexdigest()
        destination = _safe_destination(runtime, relative)
        if destination.is_symlink():
            raise DomainError(
                "conflict",
                f"Uploaded component destination is a symbolic link: {relative.as_posix()}",
            )
        if destination.exists():
            try:
                existing = hashlib.sha256(destination.read_bytes()).hexdigest()
            except OSError as exc:
                raise DomainError(
                    "needs_reconciliation",
                    f"Uploaded component destination cannot be read: {relative.as_posix()}",
                ) from exc
            if existing != digest:
                raise DomainError(
                    "conflict",
                    "Uploaded component conflicts with the new provider runtime: "
                    f"{relative.as_posix()}",
                )
            status = "preserved"
        else:
            _publish_bytes(destination, content)
            status = "migrated"
        carried.append({"path": str(destination), "sha256": digest, "status": status})
    return carried


def _record_carried_sources(recorded: dict[str, object], carried: list[dict[str, str]]) -> bool:
    raw_files = recorded.get("files")
    if not isinstance(raw_files, list) or any(not isinstance(item, dict) for item in raw_files):
        raise DomainError("needs_reconciliation", "Runtime seed manifest has no file list")
    files = cast(list[dict[str, object]], raw_files)
    known = {item.get("path") for item in files}
    changed = False
    for entry in carried:
        if entry["path"] in known:
            continue
        files.append(cast(dict[str, object], entry))
        known.add(entry["path"])
        changed = True
    return changed


def _refresh_local_seeds(runtime: Path, recorded: dict[str, object]) -> bool:
    raw_files = recorded.get("files")
    if not isinstance(raw_files, list) or any(not isinstance(item, dict) for item in raw_files):
        raise DomainError("needs_reconciliation", "Runtime seed manifest has no file list")
    files = cast(list[dict[str, object]], raw_files)

    seed_root = Path(__file__).resolve().parent.parent / SEED_DIRECTORY
    changed = False
    for seed in LOCAL_SEEDS:
        destination = runtime / seed.destination
        entry = next((item for item in files if item.get("path") == str(destination)), None)
        if entry is None:
            files.append(cast(dict[str, object], _publish(seed_root / seed.source, destination)))
            changed = True
            continue

        source = seed_root / seed.source
        content = source.read_bytes()
        source_hash = hashlib.sha256(content).hexdigest()
        previous_hash = entry.get("sha256")
        if not isinstance(previous_hash, str):
            continue
        if source_hash == previous_hash:
            continue

        if destination.is_symlink():
            continue
        try:
            destination_hash = hashlib.sha256(destination.read_bytes()).hexdigest()
        except FileNotFoundError:
            destination_hash = None
        if destination_hash == source_hash:
            entry["sha256"] = source_hash
            entry["status"] = "preserved"
            changed = True
            continue
        if destination_hash is not None and destination_hash != previous_hash:
            continue

        temporary: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as stream:
                temporary = Path(stream.name)
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            temporary.chmod(0o644)
            os.replace(temporary, destination)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
        entry["sha256"] = source_hash
        entry["status"] = "updated"
        changed = True

    return changed


def _write_manifest(path: Path, recorded: dict[str, object]) -> None:
    payload = json.dumps(recorded, ensure_ascii=False, sort_keys=True).encode("utf-8")
    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(payload)
            stream.flush()
            os.fsync(stream.fileno())
        temporary.chmod(0o600)
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _seed_files(provider: Path, runtime: Path) -> list[dict[str, str]]:
    manifest: list[dict[str, str]] = []
    for folder in RUNTIME_PACKAGES:
        source_root = provider / folder
        for source in sorted(source_root.rglob("*")):
            if not source.is_file() or source.suffix not in {".py", ".json"}:
                continue
            if source.relative_to(provider).as_posix() in LOCAL_SEED_OVERRIDES:
                continue
            if any(
                part.startswith((".", "__pycache__"))
                for part in source.relative_to(source_root).parts
            ):
                continue
            manifest.append(_publish(source, runtime / source.relative_to(provider)))

    data_root = provider / "datasets/batteryLife"
    for folder in DATA_FOLDERS:
        source_root = data_root / folder
        for source in sorted(source_root.glob("*.json")):
            manifest.append(
                _publish(source, runtime / "datasets/batteryLife" / folder / source.name)
            )

    seed_root = Path(__file__).resolve().parent.parent / SEED_DIRECTORY
    for seed in LOCAL_SEEDS:
        manifest.append(_publish(seed_root / seed.source, runtime / seed.destination))

    for package in RUNTIME_PACKAGES:
        _publish_bytes(
            runtime / package / "__init__.py",
            b'"""Project-local DeepPlatform runtime package."""\n',
        )
    return manifest


def initialize_runtime(
    provider: Path,
    runtime: Path,
    provider_commit: str,
    *,
    plugins_root: Path | None = None,
) -> None:
    """Seed ``runtime`` and carry uploaded sources over from the previous revision.

    ``plugins_root`` is the directory holding revision-scoped runtimes.  When it
    is given, the previous active revision named by ``.batteryland-active-runtime``
    supplies uploaded component sources.  The pre-revision layout, where
    ``plugins_root`` itself was the runtime, is rejected with an explicit error.
    """
    if runtime.is_symlink():
        raise DomainError("needs_reconciliation", "Runtime root is a symbolic link")
    runtime = runtime.resolve()
    runtime.mkdir(parents=True, exist_ok=True)
    _require_runtime_layout(runtime)
    if plugins_root is not None and plugins_root.is_symlink():
        raise DomainError("needs_reconciliation", "Legacy runtime root is a symbolic link")
    root = plugins_root.resolve() if plugins_root is not None else None
    if root is not None:
        _require_directory(root, "Legacy runtime root")
    if root == runtime:
        root = None
    source = _carry_source(root, runtime) if root is not None else None
    lock_path = runtime / _LOCK
    descriptor = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "r+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        marker = runtime / _MANIFEST
        if marker.exists():
            try:
                recorded = json.loads(marker.read_text(encoding="utf-8"))
            except (OSError, ValueError) as exc:
                raise DomainError(
                    "needs_reconciliation", "Runtime seed manifest is invalid"
                ) from exc
            if recorded.get("provider_commit") != provider_commit:
                raise DomainError(
                    "integration_precondition_failed",
                    "Project-local runtime was seeded from a different provider revision",
                )
            changed = _refresh_local_seeds(runtime, recorded)
            if source is not None:
                carried = _carry_uploaded_sources(source, runtime)
                changed = _record_carried_sources(recorded, carried) or changed
            if changed:
                _write_manifest(marker, recorded)
            if root is not None:
                _write_active_revision(root, runtime)
            return

        if not provider.is_dir():
            raise DomainError("provider_unavailable", "Training provider checkout is unavailable")
        copied = _seed_files(provider.resolve(), runtime)
        if source is not None:
            copied.extend(_carry_uploaded_sources(source, runtime))
        payload = json.dumps(
            {
                "schema_version": 1,
                "provider_commit": provider_commit,
                "files": copied,
            },
            ensure_ascii=False,
            sort_keys=True,
        ).encode("utf-8")
        temporary: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(dir=runtime, delete=False) as stream:
                temporary = Path(stream.name)
                stream.write(payload)
                stream.flush()
                os.fsync(stream.fileno())
            temporary.chmod(0o600)
            os.link(temporary, marker)
        except FileExistsError:
            pass
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
        if root is not None:
            _write_active_revision(root, runtime)


class RuntimeSeeder:
    """Initialise the revision runtime once, lazily and thread-safely."""

    def __init__(
        self,
        *,
        provider_root: Path,
        runtime: Path,
        provider_commit: str,
        plugins_root: Path,
        identity: Callable[[], str],
    ) -> None:
        self._provider_root = provider_root
        self._runtime = runtime
        self._provider_commit = provider_commit
        self._plugins_root = plugins_root
        self._identity = identity
        self._lock = threading.Lock()
        self._initialized = False
        self.previous_revision: str | None = None

    def ensure(self) -> None:
        if self._initialized:
            return
        with self._lock:
            if self._initialized:
                return
            self._identity()
            if self._plugins_root.is_dir() and not self._plugins_root.is_symlink():
                self.previous_revision = active_revision(self._plugins_root)
            initialize_runtime(
                self._provider_root,
                self._runtime,
                self._provider_commit,
                plugins_root=self._plugins_root,
            )
            self._initialized = True

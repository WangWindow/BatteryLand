"""Create and verify one shared data workspace per split binding.

The platform chooses ``var/workspaces/<fingerprint>``.  This module stages the
provider's expected layout exactly once: one symlink pool in ``data/`` plus the
label folders the data factories read from disk.  Workspaces are created under
a lock and published by one atomic rename, then frozen read-only.  Every later
use re-checks the manifest, the symlinks and every label against its source.

Experiments materialised before shared workspaces existed get the same layout
inside their own ``experiments/<id>/workspace``; there is no manifest or lock
because one experiment owns the directory, but the staging and publishing rules
are the same.
"""

from __future__ import annotations

import fcntl
import hashlib
import json
import os
import shutil
import tempfile
from pathlib import Path

from batteryland.common.errors import DomainError
from batteryland.common.types import Record
from batteryland.providers.deeplatform.runtime.spec import WORKSPACE_DATA_FOLDERS

MANIFEST_NAME = ".batteryland-workspace.json"
MANIFEST_SCHEMA = 1


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def metadata_directories(
    folder: str,
    aliases: list[str],
    metadata: object,
    provider_data_root: Path,
) -> list[Path]:
    """The descriptor directories for one label folder, or the provider default."""
    key = "labels" if folder == "Life labels" else "seen_unseen"
    entries = metadata if isinstance(metadata, dict) else {}
    directories: list[Path] = []
    missing = False
    for alias in aliases:
        entry = entries.get(alias)
        value = entry.get(key) if isinstance(entry, dict) else None
        if isinstance(value, str):
            directories.append(Path(value))
        else:
            missing = True
    provider_folder = provider_data_root / folder
    if not directories:
        return [provider_folder]
    if missing:
        directories.append(provider_folder)
    return directories


def _selected_aliases(selected: Record) -> list[str]:
    aliases = selected.get("source_roots")
    return (
        [alias for alias in aliases if isinstance(alias, str)] if isinstance(aliases, list) else []
    )


def _expected_labels(folder: str, selected: Record, provider_data_root: Path) -> dict[str, Path]:
    metadata = selected.get("metadata")
    expected: dict[str, Path] = {}
    for source in metadata_directories(
        folder, _selected_aliases(selected), metadata, provider_data_root
    ):
        try:
            paths = sorted(source.glob("*.json"))
        except OSError:
            continue
        for path in paths:
            if path.is_symlink() or not path.is_file():
                continue
            if folder == "seen_unseen_labels" and path.name == "all_seen_unseen_labels.json":
                # The platform always derives this merged file from the other
                # label files; a provider copy could be stale.
                continue
            expected.setdefault(path.name, path)
    return expected


def _expected_members(selected: Record) -> dict[str, Path]:
    members = selected.get("batteries")
    if not isinstance(members, list) or not members:
        raise DomainError("integration_precondition_failed", "Training split has no file map")
    expected: dict[str, Path] = {}
    for member in members:
        name = member.get("file_name")
        source = member.get("source_path")
        if not isinstance(name, str) or Path(name).name != name or not isinstance(source, str):
            raise DomainError(
                "integration_precondition_failed", "Training split file map is invalid"
            )
        if name in expected:
            raise DomainError(
                "integration_precondition_failed", "Training split repeats a file name"
            )
        path = Path(source).resolve()
        if not path.is_file():
            raise DomainError(
                "integration_precondition_failed", f"Training data source is missing: {source}"
            )
        expected[name] = path
    return expected


def _write_manifest(
    workspace: Path,
    selected: Record,
    members: dict[str, Path],
    labels: dict[str, dict[str, str]],
    merged_sha256: str,
) -> None:
    fingerprint = selected.get("workspace_fingerprint")
    if not isinstance(fingerprint, str) or not fingerprint:
        raise DomainError("integration_precondition_failed", "Shared workspace has no fingerprint")
    manifest = {
        "schema_version": MANIFEST_SCHEMA,
        "fingerprint": fingerprint,
        "members": {name: str(path) for name, path in sorted(members.items())},
        "labels": labels,
        "merged_seen_unseen_sha256": merged_sha256,
    }
    path = workspace / MANIFEST_NAME
    path.write_text(
        json.dumps(manifest, ensure_ascii=False, sort_keys=True, indent=2) + "\n",
        encoding="utf-8",
    )


def _merge_seen_unseen(seen_folder: Path) -> str:
    merged: dict[str, object] = {}
    for path in sorted(seen_folder.glob("*.json")):
        if path.name == "all_seen_unseen_labels.json" or path.is_symlink() or not path.is_file():
            continue
        with path.open(encoding="utf-8") as stream:
            value = json.load(stream)
        if not isinstance(value, dict):
            raise DomainError(
                "integration_precondition_failed",
                f"Seen/unseen label file is not an object: {path}",
            )
        merged.update(value)
    target = seen_folder / "all_seen_unseen_labels.json"
    target.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
    return sha256_file(target)


def _freeze(workspace: Path) -> None:
    for path in sorted(workspace.rglob("*"), reverse=True):
        if path.is_symlink():
            continue
        if path.is_file():
            path.chmod(0o444)
    for path in sorted(
        (path for path in workspace.rglob("*") if path.is_dir() and not path.is_symlink()),
        reverse=True,
    ):
        path.chmod(0o555)
    workspace.chmod(0o555)


def link_members(data: Path, selected: Record) -> dict[str, Path]:
    """Create the flat ``data/<battery>.pkl`` symlink pool in a fresh directory."""
    members = _expected_members(selected)
    data.mkdir()
    for name, source in sorted(members.items()):
        (data / name).symlink_to(source)
    return members


def _stage_labels(
    workspace: Path,
    selected: Record,
    provider_data_root: Path,
) -> tuple[dict[str, dict[str, str]], str]:
    labels: dict[str, dict[str, str]] = {}
    for folder in WORKSPACE_DATA_FOLDERS:
        target_folder = workspace / folder
        target_folder.mkdir()
        for name, source in sorted(_expected_labels(folder, selected, provider_data_root).items()):
            target = target_folder / name
            shutil.copyfile(source, target)
        labels[folder] = {
            path.name: sha256_file(path)
            for path in sorted(target_folder.glob("*.json"))
            if path.is_file() and not path.is_symlink()
        }
    merged_sha256 = _merge_seen_unseen(workspace / "seen_unseen_labels")
    return labels, merged_sha256


def stage_workspace_labels(
    workspace: Path,
    selected: Record,
    provider_data_root: Path,
) -> None:
    """Copy descriptor labels and the provider fallback into a legacy workspace.

    Unlike the shared workspace this copies files as provided (including a
    provider-supplied merged file) and never derives or verifies them.
    """
    aliases = _selected_aliases(selected)
    metadata = selected.get("metadata")
    for folder in WORKSPACE_DATA_FOLDERS:
        target_folder = workspace / folder
        target_folder.mkdir(parents=True, exist_ok=True)
        for source in metadata_directories(folder, aliases, metadata, provider_data_root):
            for path in source.glob("*.json"):
                target = target_folder / path.name
                if not target.exists():
                    shutil.copyfile(path, target)


def _populate(
    workspace: Path,
    selected: Record,
    provider_data_root: Path,
) -> tuple[dict[str, Path], dict[str, dict[str, str]], str]:
    members = link_members(workspace / "data", selected)
    labels, merged_sha256 = _stage_labels(workspace, selected, provider_data_root)
    _write_manifest(workspace, selected, members, labels, merged_sha256)
    return members, labels, merged_sha256


def _discard(path: Path) -> None:
    """Remove a temporary tree even when it was already frozen read-only."""
    if not path.exists():
        return
    for entry in [path, *path.rglob("*")]:
        if entry.is_dir() and not entry.is_symlink():
            entry.chmod(0o755)
    shutil.rmtree(path, ignore_errors=True)


def _refuse(workspace: Path, detail: str) -> DomainError:
    return DomainError(
        "integration_precondition_failed",
        f"Shared data workspace {workspace} is inconsistent: {detail}. "
        "Remove that directory and retry so it can be rebuilt.",
    )


def verify_workspace(
    workspace: Path,
    selected: Record,
    provider_data_root: Path,
) -> None:
    """Refuse a workspace whose manifest, links or labels no longer match."""
    if workspace.is_symlink() or not workspace.is_dir():
        raise _refuse(workspace, "not a regular directory")
    manifest_path = workspace / MANIFEST_NAME
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except OSError:
        raise _refuse(workspace, f"{MANIFEST_NAME} is missing") from None
    except ValueError:
        raise _refuse(workspace, f"{MANIFEST_NAME} is not valid JSON") from None
    if not isinstance(manifest, dict) or manifest.get("schema_version") != MANIFEST_SCHEMA:
        raise _refuse(workspace, "manifest schema is unknown")
    fingerprint = selected.get("workspace_fingerprint")
    if not isinstance(fingerprint, str) or manifest.get("fingerprint") != fingerprint:
        raise _refuse(workspace, "fingerprint differs from the current split binding")

    members = _expected_members(selected)
    data = workspace / "data"
    if data.is_symlink() or not data.is_dir():
        raise _refuse(workspace, "data link pool is missing")
    try:
        entries = sorted(data.iterdir())
    except OSError:
        raise _refuse(workspace, "data link pool cannot be read") from None
    seen: set[str] = set()
    for entry in entries:
        name = entry.name
        expected = members.get(name)
        if expected is None or not entry.is_symlink():
            raise _refuse(workspace, f"unexpected data entry {name!r}")
        try:
            target = entry.resolve(strict=True)
        except OSError:
            raise _refuse(workspace, f"data link {name!r} is broken") from None
        if target != expected:
            raise _refuse(workspace, f"data link {name!r} points at another file")
        seen.add(name)
    missing = sorted(set(members) - seen)
    if missing:
        raise _refuse(workspace, f"data links are missing: {', '.join(missing[:5])}")

    for folder in WORKSPACE_DATA_FOLDERS:
        expected_labels = _expected_labels(folder, selected, provider_data_root)
        folder_path = workspace / folder
        if folder_path.is_symlink() or not folder_path.is_dir():
            raise _refuse(workspace, f"label folder {folder!r} is missing")
        actual = {
            path.name: path
            for path in sorted(folder_path.glob("*.json"))
            if not path.is_symlink() and path.is_file()
        }
        names = set(expected_labels)
        if folder == "seen_unseen_labels":
            names.add("all_seen_unseen_labels.json")
        if set(actual) != names:
            raise _refuse(workspace, f"label folder {folder!r} has a different file set")
        for name, source in expected_labels.items():
            if sha256_file(actual[name]) != sha256_file(source):
                raise _refuse(workspace, f"label {folder}/{name} differs from its source")
        if folder == "seen_unseen_labels":
            merged = json.loads(actual["all_seen_unseen_labels.json"].read_text(encoding="utf-8"))
            rebuilt: dict[str, object] = {}
            for name in sorted(names - {"all_seen_unseen_labels.json"}):
                value = json.loads(actual[name].read_text(encoding="utf-8"))
                if not isinstance(value, dict):
                    raise _refuse(workspace, f"label {folder}/{name} is not an object")
                rebuilt.update(value)
            if merged != rebuilt:
                raise _refuse(workspace, "merged seen/unseen labels are stale")


def ensure_workspace(
    workspace_root: Path,
    workspace: Path,
    selected: Record,
    provider_data_root: Path,
) -> Path:
    """Create the workspace atomically under a lock, or verify the existing one."""
    root = workspace_root.resolve()
    if root.is_symlink():
        raise DomainError("integration_precondition_failed", "Workspace root is a symbolic link")
    root.mkdir(parents=True, exist_ok=True)
    workspace = workspace.resolve()
    if workspace.parent != root or workspace.is_symlink():
        raise DomainError(
            "integration_precondition_failed", "Shared workspace is outside its managed root"
        )
    lock_path = root / f".{workspace.name}.lock"
    descriptor = os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "r+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if workspace.exists():
            verify_workspace(workspace, selected, provider_data_root)
            return workspace
        temporary = Path(tempfile.mkdtemp(prefix=".tmp-", dir=root))
        try:
            temporary.chmod(0o755)
            _populate(temporary, selected, provider_data_root)
            _freeze(temporary)
            try:
                os.rename(temporary, workspace)
            except OSError:
                if not workspace.exists():
                    raise
        finally:
            if temporary.exists():
                _discard(temporary)
        verify_workspace(workspace, selected, provider_data_root)
        return workspace


def verify_member_links(data: Path, selected: Record) -> None:
    """Refuse a pool that is not exactly one link per recorded member.

    Entries are inspected with ``lstat`` first, so a link is never followed to
    decide whether it is an acceptable entry; only the target comparison follows
    it, and a link whose target is missing is reported as missing.
    """
    if data.is_symlink() or not data.is_dir():
        raise DomainError("integration_precondition_failed", "Training data pool is unsafe")
    members = _expected_members(selected)
    try:
        entries = sorted(data.iterdir())
    except OSError:
        raise DomainError(
            "integration_precondition_failed", "Training data pool is unsafe"
        ) from None
    seen: set[str] = set()
    for entry in entries:
        expected = members.get(entry.name)
        if expected is None or not entry.is_symlink():
            raise DomainError(
                "integration_precondition_failed",
                "A staged battery file differs from its source",
            )
        try:
            target = entry.resolve(strict=True)
        except OSError:
            raise DomainError(
                "integration_precondition_failed", "A staged battery file is missing"
            ) from None
        if target != expected:
            raise DomainError(
                "integration_precondition_failed",
                "A staged battery file differs from its source",
            )
        seen.add(entry.name)
    if seen != set(members):
        raise DomainError("integration_precondition_failed", "A staged battery file is missing")


def verify_experiment_workspace(workspace: Path, selected: Record) -> None:
    """Refuse an experiment-owned workspace whose member links no longer match."""
    if workspace.is_symlink() or not workspace.is_dir():
        raise DomainError("integration_precondition_failed", "Per-experiment workspace is unsafe")
    verify_member_links(workspace / "data", selected)


def stage_experiment_workspace(
    workspace: Path,
    selected: Record,
    provider_data_root: Path,
) -> Path:
    """Stage the legacy per-experiment data root atomically, or verify the existing one."""
    parent = workspace.parent
    if parent.is_symlink():
        raise DomainError("integration_precondition_failed", "Experiment root is a symbolic link")
    root = parent.resolve()
    root.mkdir(parents=True, exist_ok=True)
    if workspace.is_symlink() or workspace.resolve().parent != root:
        raise DomainError(
            "integration_precondition_failed",
            "Per-experiment workspace is outside its managed root",
        )
    workspace = root / workspace.name
    if workspace.exists():
        verify_experiment_workspace(workspace, selected)
        return workspace
    temporary = Path(tempfile.mkdtemp(prefix=".tmp-", dir=root))
    try:
        temporary.chmod(0o755)
        link_members(temporary / "data", selected)
        stage_workspace_labels(temporary, selected, provider_data_root)
        try:
            os.rename(temporary, workspace)
        except OSError:
            if workspace.is_symlink() or not workspace.exists():
                raise
    finally:
        if temporary.exists():
            _discard(temporary)
    verify_experiment_workspace(workspace, selected)
    return workspace

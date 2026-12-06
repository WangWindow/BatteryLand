"""Content manifest for the pinned DeepPlatform provider checkout.

The provider used to be identified by ``git rev-parse HEAD`` plus a clean
``git status``.  That made a plain copy of the provider unusable and made the
same file content appear different just because the checkout stood at another
commit.  This module identifies the provider by the bytes the platform and the
training runtime actually read instead.

Covered files
-------------
``main.py``
    The entry point executed for every training run.
``components/``, ``task/``, ``utils/``, ``tools/`` (``*.py``, ``*.json``)
    Seeded into the project-local runtime.  ``utils/sync_flat_symlinks.py`` is
    excluded because :mod:`batteryland.providers.deeplatform.provider.seeds`
    always publishes BatteryLand's own seed over it.
``core/``, ``frame/`` (``*.py``)
    Imported directly from the provider checkout by the bridge and the
    training process.
``datasets/batteryLife/Life labels/``, ``seen_unseen_labels/``, ``data_split/``
    (``*.json``)
    Provider data metadata read by the analysis service, the built-in split
    indexer, and the data factories.

Nothing outside those paths participates in the identity, so an unrelated
``examples/`` or ``tests/`` directory may differ between checkouts.  Files that
the training environment would import or read are checked for both content and
unexpected additions.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

MANIFEST_PATH = Path(__file__).with_name("provider_manifest.json")
SCHEMA_VERSION = 1
COPIED_SOURCE_FOLDERS = ("components", "task", "utils", "tools")
IMPORTED_SOURCE_FOLDERS = ("core", "frame")
DATA_FOLDERS = ("Life labels", "seen_unseen_labels", "data_split")
ENTRY_FILES = ("main.py",)
LOCAL_SEED_OVERRIDES = frozenset({"utils/sync_flat_symlinks.py"})
_SHA256 = re.compile(r"^[0-9a-f]{64}$")
_DIGEST_CHUNK = 1024 * 1024


class ManifestError(ValueError):
    """The provider checkout or the committed manifest cannot be verified."""


@dataclass(frozen=True, slots=True)
class ManifestFile:
    path: str
    sha256: str


@dataclass(frozen=True, slots=True)
class ProviderManifest:
    revision: str
    files: tuple[ManifestFile, ...]

    @property
    def digests(self) -> dict[str, str]:
        return {item.path: item.sha256 for item in self.files}


_MANIFEST_LOCK = threading.Lock()
_MANIFEST: ProviderManifest | None = None
_VERIFIED_LOCK = threading.Lock()
_VERIFIED: dict[tuple[str, str], str] = {}


def committed_manifest() -> ProviderManifest:
    """Return the committed manifest, loading it once per process."""
    global _MANIFEST
    with _MANIFEST_LOCK:
        if _MANIFEST is None:
            _MANIFEST = load_manifest()
        return _MANIFEST


def provider_revision() -> str:
    """Return the pinned revision id without assuming git metadata exists."""
    return committed_manifest().revision


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(_DIGEST_CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def is_covered(relative: str) -> bool:
    """Return whether ``relative`` is part of the provider identity."""
    path = PurePosixPath(relative)
    if path.is_absolute() or ".." in path.parts:
        return False
    if any(part.startswith((".", "__pycache__")) for part in path.parts):
        return False
    if relative in LOCAL_SEED_OVERRIDES:
        return False
    parts = path.parts
    if relative in ENTRY_FILES:
        return True
    if parts and parts[0] in COPIED_SOURCE_FOLDERS:
        return path.suffix in {".py", ".json"}
    if parts and parts[0] in IMPORTED_SOURCE_FOLDERS:
        return path.suffix == ".py"
    if (
        len(parts) == 4
        and parts[0] == "datasets"
        and parts[1] == "batteryLife"
        and parts[2] in DATA_FOLDERS
    ):
        return path.suffix == ".json"
    return False


def _walk_source_folder(root: Path, folder: str, suffixes: set[str]) -> Iterator[str]:
    base = root / folder
    if not base.is_dir():
        return
    for directory, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(name for name in dirnames if not name.startswith((".", "__pycache__")))
        for filename in sorted(filenames):
            if filename.startswith("."):
                continue
            path = Path(directory) / filename
            if path.suffix not in suffixes:
                continue
            relative = path.relative_to(root).as_posix()
            if is_covered(relative):
                yield relative


def _data_folder_files(root: Path, folder: str) -> Iterator[str]:
    base = root / "datasets" / "batteryLife" / folder
    if not base.is_dir():
        return
    for path in sorted(base.iterdir()):
        if not path.is_file() or path.suffix != ".json" or path.name.startswith("."):
            continue
        relative = path.relative_to(root).as_posix()
        if is_covered(relative):
            yield relative


def covered_paths(provider_root: Path) -> list[str]:
    """List every provider file that belongs to the identity."""
    root = Path(provider_root)
    paths: list[str] = []
    for folder in COPIED_SOURCE_FOLDERS:
        paths.extend(_walk_source_folder(root, folder, {".py", ".json"}))
    for folder in IMPORTED_SOURCE_FOLDERS:
        paths.extend(_walk_source_folder(root, folder, {".py"}))
    for folder in DATA_FOLDERS:
        paths.extend(_data_folder_files(root, folder))
    for entry in ENTRY_FILES:
        path = root / entry
        if path.is_file() and is_covered(entry):
            paths.append(entry)
    return sorted(paths)


def scan(provider_root: Path) -> list[ManifestFile]:
    """Hash every covered file in the provider checkout."""
    root = Path(provider_root)
    if not root.is_dir():
        raise ManifestError(f"Provider checkout {root} is unavailable")
    entries: list[ManifestFile] = []
    for relative in covered_paths(root):
        try:
            entries.append(ManifestFile(relative, _sha256(root / relative)))
        except OSError as exc:
            raise ManifestError(f"Provider file {relative} cannot be read: {exc}") from exc
    if not entries:
        raise ManifestError(f"Provider checkout {root} contains no covered files")
    if "main.py" not in {item.path for item in entries}:
        raise ManifestError(f"Provider checkout {root} has no main.py")
    return entries


def load_manifest(path: Path = MANIFEST_PATH) -> ProviderManifest:
    """Read and validate a committed manifest."""
    target = Path(path)
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ManifestError(f"Provider manifest {target} cannot be read: {exc}") from exc
    if not isinstance(raw, dict) or set(raw) != {"schema_version", "revision", "files"}:
        raise ManifestError(f"Provider manifest {target} has an unexpected structure")
    if raw.get("schema_version") != SCHEMA_VERSION:
        raise ManifestError(f"Provider manifest {target} has an unsupported schema version")
    revision = raw.get("revision")
    if not isinstance(revision, str) or not revision.strip():
        raise ManifestError(f"Provider manifest {target} has no revision")
    raw_files = raw.get("files")
    if not isinstance(raw_files, list) or not raw_files:
        raise ManifestError(f"Provider manifest {target} has no file list")
    files: list[ManifestFile] = []
    for item in raw_files:
        if not isinstance(item, dict) or set(item) != {"path", "sha256"}:
            raise ManifestError(f"Provider manifest {target} has an invalid file entry")
        relative, digest = item.get("path"), item.get("sha256")
        if (
            not isinstance(relative, str)
            or not is_covered(relative)
            or not isinstance(digest, str)
            or _SHA256.fullmatch(digest) is None
        ):
            raise ManifestError(f"Provider manifest {target} has an invalid file entry")
        files.append(ManifestFile(relative, digest))
    paths = [item.path for item in files]
    if paths != sorted(paths) or len(paths) != len(set(paths)):
        raise ManifestError(f"Provider manifest {target} must list unique sorted paths")
    return ProviderManifest(revision, tuple(files))


def _fingerprint(root: Path, paths: Sequence[str], revision: str) -> str:
    """Cheap directory listing used to skip rehashing an unchanged checkout."""
    digest = hashlib.sha256()
    digest.update(revision.encode("utf-8") + b"\0")
    for relative in paths:
        try:
            status = (root / relative).stat()
        except OSError as exc:
            raise ManifestError(f"Provider file {relative} cannot be read: {exc}") from exc
        digest.update(relative.encode("utf-8") + b"\0")
        digest.update(str(status.st_size).encode("ascii") + b"\0")
        digest.update(str(status.st_mtime_ns).encode("ascii") + b"\0")
    return digest.hexdigest()


def _preview(paths: Sequence[str]) -> str:
    shown = ", ".join(paths[:5])
    if len(paths) > 5:
        shown += f" (and {len(paths) - 5} more)"
    return shown


def _mismatch_message(
    root: Path,
    revision: str,
    *,
    missing: Sequence[str],
    modified: Sequence[str],
    extra: Sequence[str],
) -> str:
    parts = []
    if missing:
        parts.append(f"missing: {_preview(missing)}")
    if modified:
        parts.append(f"modified: {_preview(modified)}")
    if extra:
        parts.append(f"unexpected: {_preview(extra)}")
    return (
        f"Training provider content at {root} differs from the committed manifest for "
        f"revision {revision} ({'; '.join(parts)}). To adopt a new provider revision, update "
        "the provider checkout, run `python -m "
        "batteryland.providers.deeplatform.provider_manifest --update`, and commit the updated "
        "manifest."
    )


def verify(
    provider_root: Path,
    *,
    manifest: ProviderManifest | None = None,
    use_cache: bool = True,
) -> str:
    """Verify the provider content and return its revision id.

    Args:
        provider_root: Any checkout or plain copy of the provider directory.
        manifest: Manifest to verify against; defaults to the committed one.
        use_cache: Reuse a previous result while the covered directory listing
            (paths, sizes and modification times) is unchanged.

    Raises:
        ManifestError: The checkout is unavailable or differs from the manifest.
    """
    root = Path(provider_root)
    if not root.is_dir():
        raise ManifestError(f"Training provider checkout {root} is unavailable")
    selected = manifest or committed_manifest()
    try:
        discovered = set(covered_paths(root))
    except OSError as exc:
        raise ManifestError(f"Training provider checkout {root} cannot be read: {exc}") from exc
    expected = selected.digests
    key = (str(root.resolve()), selected.revision)
    fingerprint: str | None = None
    if use_cache:
        fingerprint = _fingerprint(root, sorted(discovered), selected.revision)
        with _VERIFIED_LOCK:
            if _VERIFIED.get(key) == fingerprint:
                return selected.revision

    missing = sorted(set(expected) - discovered)
    extra = sorted(discovered - set(expected))
    modified: list[str] = []
    for relative in sorted(set(expected) & discovered):
        try:
            digest = _sha256(root / relative)
        except OSError as exc:
            raise ManifestError(f"Provider file {relative} cannot be read: {exc}") from exc
        if digest != expected[relative]:
            modified.append(relative)
    if missing or modified or extra:
        raise ManifestError(
            _mismatch_message(
                root, selected.revision, missing=missing, modified=modified, extra=extra
            )
        )
    if fingerprint is not None:
        with _VERIFIED_LOCK:
            _VERIFIED[key] = fingerprint
    return selected.revision


def _git_revision(provider_root: Path) -> str | None:
    """Return the checkout's commit when git metadata happens to be present."""
    try:
        result = subprocess.run(
            ["git", "-C", str(provider_root), "rev-parse", "HEAD"],
            capture_output=True,
            text=True,
            timeout=10,
            check=True,
        )
    except OSError, subprocess.SubprocessError:
        return None
    revision = result.stdout.strip()
    return revision or None


def _write_manifest(path: Path, revision: str, files: Sequence[ManifestFile]) -> None:
    payload = json.dumps(
        {
            "schema_version": SCHEMA_VERSION,
            "revision": revision,
            "files": [{"path": item.path, "sha256": item.sha256} for item in files],
        },
        indent=2,
        sort_keys=True,
    )
    temporary: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, delete=False
        ) as stream:
            temporary = Path(stream.name)
            stream.write(payload + "\n")
            stream.flush()
            os.fsync(stream.fileno())
        temporary.chmod(0o644)
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Generate or verify the pinned DeepPlatform provider content manifest."
    )
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument(
        "--update",
        action="store_true",
        help="regenerate the committed manifest from the provider checkout",
    )
    action.add_argument(
        "--check",
        action="store_true",
        help="verify the provider checkout against the committed manifest",
    )
    parser.add_argument(
        "--provider-root",
        type=Path,
        help="provider checkout or plain copy; defaults to BATTERYLAND_PROVIDER_ROOT",
    )
    parser.add_argument(
        "--revision",
        help="revision id to record with --update (defaults to git HEAD when available)",
    )
    return parser


def _provider_root(argument: Path | None) -> Path:
    if argument is not None:
        return Path(os.path.abspath(os.path.expanduser(argument)))
    from batteryland.config import Settings

    return Settings.from_env().provider_root


def main(argv: Sequence[str] | None = None) -> int:
    arguments = _parser().parse_args(argv)
    provider_root = _provider_root(arguments.provider_root)
    if arguments.check:
        try:
            manifest = load_manifest()
            revision = verify(provider_root, manifest=manifest)
        except ManifestError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        print(f"Provider manifest check: ok ({revision}, {len(manifest.files)} files)")
        return 0

    try:
        files = scan(provider_root)
        revision = arguments.revision or _git_revision(provider_root)
        if revision is None:
            current = committed_manifest()
            if tuple(files) != current.files:
                raise ManifestError(
                    f"Provider checkout {provider_root} has no git metadata; pass "
                    "--revision with the revision id to record for this content."
                )
            revision = current.revision
        _write_manifest(MANIFEST_PATH, revision, files)
    except (ManifestError, OSError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    total = sum((provider_root / item.path).stat().st_size for item in files)
    print(
        f"Provider manifest updated: {revision}, {len(files)} files, {total} bytes -> "
        f"{MANIFEST_PATH}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

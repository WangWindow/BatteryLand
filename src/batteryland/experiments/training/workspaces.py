"""Identity and shared location for a split's read-only data workspace.

A workspace is shared by every experiment that uses the same split version and
the same source roots.  The provider plugin owns the on-disk layout and the
label folder names; this module only derives a stable fingerprint over the
facts the platform controls and reports workspace usage to the doctor and the
startup facts.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from batteryland.common.storage import managed_directory_statistics

WORKSPACES_DIRECTORY = "workspaces"
FINGERPRINT_VERSION = 1


def _directory_digest(directory: Path) -> str:
    """Hash the names and content of the ``*.json`` files a workspace copies."""
    digest = hashlib.sha256()
    try:
        files = sorted(directory.glob("*.json"))
    except OSError:
        files = []
    for path in files:
        if path.is_symlink() or not path.is_file():
            continue
        digest.update(path.name.encode("utf-8") + b"\0")
        try:
            content = path.read_bytes()
        except OSError:
            digest.update(b"unreadable\0")
            continue
        digest.update(hashlib.sha256(content).digest())
    return digest.hexdigest()


def workspace_fingerprint(
    *,
    roots: Mapping[str, Path],
    metadata: Mapping[str, Mapping[str, Any]],
    split_identity: Mapping[str, Any],
    provider_revision: str,
) -> str:
    """Return the digest that names one shared data workspace.

    Covered inputs: the sorted ``(root alias, resolved root path)`` pairs, the
    descriptor label and seen/unseen directories with the content digest of
    their JSON files (or the provider revision when the provider-owned defaults
    are used), and the split document identity plus a content hash.
    """
    digest = hashlib.sha256()
    digest.update(f"workspace-v{FINGERPRINT_VERSION}\0".encode())
    for alias in sorted(roots):
        root = Path(roots[alias]).resolve()
        digest.update(f"root\0{alias}\0{root}\0".encode())
        entry = metadata.get(alias) or {}
        for key in ("labels", "seen_unseen"):
            value = entry.get(key)
            if isinstance(value, str):
                directory = Path(value).resolve()
                digest.update(
                    f"{key}\0directory\0{directory}\0{_directory_digest(directory)}\0".encode()
                )
            else:
                digest.update(f"{key}\0provider\0{provider_revision}\0".encode())
    digest.update(
        b"split\0"
        + json.dumps(
            dict(sorted(split_identity.items())),
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode()
        + b"\0"
    )
    return digest.hexdigest()


def workspaces_root(storage_root: Path) -> Path:
    """The managed parent directory for every shared workspace."""
    return storage_root.resolve() / WORKSPACES_DIRECTORY


def workspace_statistics(root: Path) -> tuple[int, int]:
    """Return ``(workspace count, regular-file bytes)`` without following links."""
    return managed_directory_statistics(root)

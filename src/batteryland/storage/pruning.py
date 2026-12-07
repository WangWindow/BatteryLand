"""Declarative cleanup policies and the one executor that applies them.

Policies are data: each names a registered root, the kind of entry it manages,
and the limits that keep entries (age, a total-size budget) or retain them
(references).  :func:`execute` is the only code that deletes, and every caller
passes the same settings, protected paths and reference names it always used.
Nothing outside these policies deletes managed data automatically.
"""

from __future__ import annotations

import shutil
import time
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Literal

from batteryland.storage.measure import measure
from batteryland.storage.roots import StorageRoots

# A just-written export archive is kept for this long even when older than the
# configured TTL, so a response cannot lose the file between stat and stream.
EXPORT_FRESH_SECONDS = 300


@dataclass(frozen=True)
class RetentionPolicy:
    """One declarative cleanup rule over one registered storage root.

    Attributes:
        name: Stable policy identifier used by callers and tests.
        root: Registered root name from :mod:`batteryland.storage.roots`.
        kind: Whether the policy manages files or directories.
        suffix: Optional case-insensitive file suffix for file policies.
        max_age_seconds: Delete entries older than this; zero disables age.
        max_bytes: Delete oldest entries while the total exceeds this; zero
            disables the size budget.
        fresh_seconds: Entries at most this old are never deleted but still
            count toward the size budget.
        keep_active: Retain the entry named as the active one.
        keep_previous: Retain the entry named as the previous one.
        keep_referenced: Retain every name in the caller's reference set.
        by_reference: Delete entries not retained even when no age or size
            limit is configured; a reference-driven root uses this.
    """

    name: str
    root: str
    kind: Literal["file", "directory"]
    suffix: str | None = None
    max_age_seconds: int = 0
    max_bytes: int = 0
    fresh_seconds: int = 0
    keep_active: bool = False
    keep_previous: bool = False
    keep_referenced: bool = False
    by_reference: bool = False


EXPORT_CACHE = RetentionPolicy(
    name="export-cache",
    root="exports",
    kind="file",
    suffix=".zip",
    fresh_seconds=EXPORT_FRESH_SECONDS,
)

RUNTIME_REVISIONS = RetentionPolicy(
    name="runtime-revisions",
    root="training_plugins",
    kind="directory",
    keep_active=True,
    keep_previous=True,
    keep_referenced=True,
    by_reference=True,
)

POLICIES: dict[str, RetentionPolicy] = {
    policy.name: policy for policy in (EXPORT_CACHE, RUNTIME_REVISIONS)
}


def configured_export_cache(ttl_seconds: int, max_bytes: int) -> RetentionPolicy:
    """Return the export policy carrying the deployment's limits."""
    return replace(
        EXPORT_CACHE,
        max_age_seconds=ttl_seconds,
        max_bytes=max_bytes,
    )


def execute(
    policy: RetentionPolicy,
    roots: StorageRoots,
    *,
    now: float | None = None,
    protected: set[Path] | frozenset[Path] = frozenset(),
    referenced: set[str] | frozenset[str] = frozenset(),
    active: str | None = None,
    previous: str | None = None,
) -> list[str]:
    """Apply ``policy`` below ``roots`` and return the removed entry names.

    ``protected`` paths are active leases and are never deleted.  ``referenced``
    names, the ``active`` name and the ``previous`` name are retained when the
    policy asks for them.  A failure to delete one file leaves it in place and
    continues; a failure to delete a directory propagates so the caller can
    report it.
    """
    moment = time.time() if now is None else now
    retained = _retained_names(policy, referenced, active, previous)
    root = roots.path(policy.root)
    if policy.kind == "file":
        return _execute_files(policy, root, moment, protected, retained)
    return _execute_directories(policy, root, moment, retained)


def _retained_names(
    policy: RetentionPolicy,
    referenced: set[str] | frozenset[str],
    active: str | None,
    previous: str | None,
) -> set[str]:
    retained: set[str] = set()
    if policy.keep_referenced:
        retained.update(referenced)
    if policy.keep_active and active:
        retained.add(active)
    if policy.keep_previous and previous:
        retained.add(previous)
    return retained


def _execute_files(
    policy: RetentionPolicy,
    root: Path,
    moment: float,
    protected: set[Path] | frozenset[Path],
    retained: set[str],
) -> list[str]:
    # The historical eviction followed a symlinked exports root; keep that
    # behaviour for the cache rather than silently changing what it cleans.
    if not root.is_dir():
        return []
    guarded = {path.resolve() for path in protected}
    entries: list[tuple[float, int, Path]] = []
    try:
        candidates = sorted(root.iterdir())
    except OSError:
        return []
    for path in candidates:
        if path.is_symlink() or not path.is_file() or not _matches(policy, path):
            continue
        if path.name in retained:
            continue
        try:
            info = path.stat()
        except OSError:
            continue
        entries.append((info.st_mtime, info.st_size, path))

    removed: list[str] = []
    remaining: list[tuple[float, int, Path]] = []
    for mtime, size, path in entries:
        age = moment - mtime
        if (
            path.resolve() in guarded
            or age <= policy.fresh_seconds
            or policy.max_age_seconds <= 0
            or age <= policy.max_age_seconds
        ):
            remaining.append((mtime, size, path))
            continue
        try:
            path.unlink()
        except OSError:
            remaining.append((mtime, size, path))
            continue
        removed.append(path.name)

    if policy.max_bytes <= 0:
        return removed
    total = sum(size for _, size, _ in remaining)
    for mtime, size, path in sorted(remaining, key=lambda item: (item[0], item[2].name)):
        if total <= policy.max_bytes:
            break
        if path.resolve() in guarded or moment - mtime <= policy.fresh_seconds:
            continue
        if path.name in retained:
            continue
        try:
            path.unlink()
        except OSError:
            continue
        total -= size
        removed.append(path.name)
    return removed


def _execute_directories(
    policy: RetentionPolicy,
    root: Path,
    moment: float,
    retained: set[str],
) -> list[str]:
    if not root.is_dir() or root.is_symlink():
        return []
    candidates: list[tuple[float, int, Path]] = []
    try:
        entries = sorted(root.iterdir())
    except OSError:
        return []
    for entry in entries:
        if entry.name.startswith(".") or entry.is_symlink() or not entry.is_dir():
            continue
        if entry.name in retained:
            continue
        try:
            info = entry.stat()
        except OSError:
            continue
        size = measure(entry)[1] if policy.max_bytes > 0 else 0
        candidates.append((info.st_mtime, size, entry))

    removed: list[str] = []
    remaining: list[tuple[float, int, Path]] = []
    for mtime, size, path in candidates:
        if policy.by_reference:
            shutil.rmtree(path)
            removed.append(path.name)
            continue
        age = moment - mtime
        if (
            policy.max_age_seconds <= 0
            or age <= policy.fresh_seconds
            or age <= policy.max_age_seconds
        ):
            remaining.append((mtime, size, path))
            continue
        shutil.rmtree(path)
        removed.append(path.name)

    if policy.max_bytes <= 0:
        return removed
    total = sum(size for _, size, _ in remaining)
    for mtime, size, path in sorted(remaining, key=lambda item: (item[0], item[2].name)):
        if total <= policy.max_bytes:
            break
        if moment - mtime <= policy.fresh_seconds or path.name in retained:
            continue
        shutil.rmtree(path)
        total -= size
        removed.append(path.name)
    return removed


def _matches(policy: RetentionPolicy, path: Path) -> bool:
    if policy.suffix is None:
        return True
    return path.suffix.casefold() == policy.suffix.casefold()

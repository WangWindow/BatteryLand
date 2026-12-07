"""Read-only file measurements shared by the report and cleanup proposals.

Traversal and size measurement never follow a symbolic link, so a report or a
dry-run can measure any managed root without changing it or inflating sizes with
linked data.  Nothing here writes.
"""

from __future__ import annotations

import os
import stat
from datetime import UTC, datetime
from pathlib import Path


def file_size(path: Path) -> int:
    """Return the regular-file size of ``path`` or zero for anything else."""
    try:
        if path.is_symlink() or not path.is_file():
            return 0
        return path.stat().st_size
    except OSError:
        return 0


def measure(path: Path) -> tuple[int, int]:
    """Return ``(regular file count, bytes)`` without following symbolic links."""
    if path.is_symlink():
        return 0, 0
    if path.is_file():
        return 1, file_size(path)
    if not path.is_dir():
        return 0, 0
    count = 0
    size = 0
    for current, dirnames, filenames in os.walk(path, followlinks=False):
        directory = Path(current)
        dirnames[:] = [name for name in dirnames if not (directory / name).is_symlink()]
        for name in filenames:
            target = directory / name
            if target.is_symlink():
                continue
            try:
                info = target.stat()
            except OSError:
                continue
            if stat.S_ISREG(info.st_mode):
                count += 1
                size += info.st_size
    return count, size


def file_measure(path: Path) -> tuple[int, int]:
    """Return ``(1, bytes)`` for a regular file and ``(0, 0)`` otherwise."""
    if path.is_symlink() or not path.is_file():
        return 0, 0
    return 1, file_size(path)


def files(root: Path) -> list[Path]:
    """Return every regular file below ``root`` without following links."""
    paths: list[Path] = []
    for current, dirnames, filenames in os.walk(root, followlinks=False):
        directory = Path(current)
        dirnames[:] = [name for name in dirnames if not (directory / name).is_symlink()]
        for name in filenames:
            path = directory / name
            if not path.is_symlink() and path.is_file():
                paths.append(path)
    return paths


def age_days(path: Path, moment: datetime) -> float:
    """Return the age of ``path`` in days, clamped at zero on errors."""
    try:
        modified = datetime.fromtimestamp(path.stat().st_mtime, UTC)
    except OSError:
        return 0.0
    return max(0.0, (moment - modified).total_seconds() / 86400)


def is_empty(directory: Path) -> bool:
    """Whether a directory has no entries at all."""
    try:
        return next(directory.iterdir(), None) is None
    except OSError:
        return False


def is_empty_tree(directory: Path) -> bool:
    """Whether a directory holds no files and no symbolic links at any depth.

    Empty subdirectories do not make a tree non-empty: removing the top
    directory would only delete directories.  A symbolic link is treated as
    content because it may point at data someone still needs.
    """
    try:
        entries = list(directory.iterdir())
    except OSError:
        return False
    for entry in entries:
        if entry.is_symlink() or not entry.is_dir():
            return False
        if not is_empty_tree(entry):
            return False
    return True

"""Atomic filesystem writes and publish-once helpers.

Temporary files live in the destination directory so a rename or hard link
never crosses a filesystem.  Callers spell out whether an existing target is
replaced, refused, or accepted only when its bytes match; those differences are
deliberate and visible at the call site.
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, BinaryIO

from batteryland.common.errors import DomainError

_DEFAULT_MODE = 0o666
_DEFAULT_SUFFIX = ".tmp"


def _open_temporary(directory: Path, prefix: str) -> tuple[Path, BinaryIO]:
    """Create an exclusive temporary file whose mode follows the process umask."""
    for _ in range(100):
        path = directory / f"{prefix}{secrets.token_hex(8)}{_DEFAULT_SUFFIX}"
        try:
            descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, _DEFAULT_MODE)
        except FileExistsError:
            continue
        return path, os.fdopen(descriptor, "wb")
    raise FileExistsError(f"Could not allocate a temporary file in {directory}")


@contextmanager
def atomic_replace(
    target: Path,
    *,
    mode: int | None = None,
    fsync: bool = False,
    prefix: str = ".",
) -> Generator[BinaryIO]:
    """Yield a binary stream and replace ``target`` with it on a clean exit.

    With ``mode=None`` the temporary file keeps the mode the umask gave it,
    matching a plain ``Path.write_text``.  An explicit mode is applied with
    ``chmod`` after writing, matching callers that publish world-readable
    literals.  On error the target is untouched and the temporary file removed.
    """
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary, stream = _open_temporary(target.parent, prefix)
    try:
        with stream:
            yield stream
            stream.flush()
            if fsync:
                os.fsync(stream.fileno())
        if mode is not None:
            os.chmod(temporary, mode)
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


@contextmanager
def atomic_replace_path(
    target: Path,
    *,
    mode: int | None = None,
    fsync: bool = False,
    prefix: str = ".",
) -> Generator[Path]:
    """Yield a temporary path and replace ``target`` with it on a clean exit.

    Path-based writers (for example safetensors) need a filename rather than a
    stream.  The temporary file exists with the umask mode when it is yielded;
    an explicit ``mode`` is applied after writing, and the same cleanup and
    replace rules as :func:`atomic_replace` apply.
    """
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary, stream = _open_temporary(target.parent, prefix)
    stream.close()
    try:
        yield temporary
        if fsync:
            with temporary.open("rb") as output:
                os.fsync(output.fileno())
        if mode is not None:
            os.chmod(temporary, mode)
        os.replace(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


def replace_bytes(
    target: Path,
    content: bytes,
    *,
    mode: int | None = None,
    fsync: bool = False,
) -> None:
    """Atomically replace ``target`` with ``content``."""
    with atomic_replace(target, mode=mode, fsync=fsync) as stream:
        stream.write(content)


def replace_text(
    target: Path,
    text: str,
    *,
    encoding: str = "utf-8",
    mode: int | None = None,
    fsync: bool = False,
) -> None:
    """Atomically replace ``target`` with encoded text."""
    replace_bytes(target, text.encode(encoding), mode=mode, fsync=fsync)


def replace_json(
    target: Path,
    value: Any,
    *,
    ensure_ascii: bool = False,
    indent: int | None = None,
    sort_keys: bool = False,
    separators: tuple[str, str] | None = None,
    trailing_newline: bool = False,
    mode: int | None = None,
    fsync: bool = False,
) -> None:
    """Atomically replace ``target`` with one JSON document."""
    text = json.dumps(
        value,
        ensure_ascii=ensure_ascii,
        allow_nan=False,
        indent=indent,
        sort_keys=sort_keys,
        separators=separators,
    )
    if trailing_newline:
        text += "\n"
    replace_text(target, text, mode=mode, fsync=fsync)


def publish_once(
    target: Path,
    content: bytes,
    *,
    mode: int | None = 0o600,
    fsync: bool = True,
) -> None:
    """Create ``target`` from ``content`` exactly once.

    The temporary file is fsynced before the hard link, so an interrupted write
    leaves either the complete target or no target.  Raises ``FileExistsError``
    when another file already owns the name; the existing bytes are untouched.
    """
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary, stream = _open_temporary(target.parent, ".")
    try:
        with stream:
            stream.write(content)
            stream.flush()
            if fsync:
                os.fsync(stream.fileno())
        if mode is not None:
            os.chmod(temporary, mode)
        os.link(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)


def copy_hashed(
    source: BinaryIO,
    target: Path,
    *,
    limit: int | None = None,
    empty_message: str = "Upload must not be empty",
    limit_message: str = "Upload exceeds the configured size limit",
    chunk_size: int = 65536,
    mode: int | None = 0o600,
) -> tuple[str, int]:
    """Copy ``source`` to a new ``target`` once, returning ``(sha256, size)``.

    ``limit`` also enforces the non-empty check; pass ``None`` to copy a file
    whose size has no bound.  The hard link refuses to replace an existing
    target, so a duplicate upload cannot silently overwrite stored bytes.
    """
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary, output = _open_temporary(target.parent, ".")
    digest = hashlib.sha256()
    size = 0
    try:
        with output:
            while chunk := source.read(chunk_size):
                size += len(chunk)
                if limit is not None and size > limit:
                    raise DomainError("invalid_input", limit_message)
                digest.update(chunk)
                output.write(chunk)
            if limit is not None and not size:
                raise DomainError("invalid_input", empty_message)
            output.flush()
            os.fsync(output.fileno())
        if mode is not None:
            os.chmod(temporary, mode)
        os.link(temporary, target)
    finally:
        temporary.unlink(missing_ok=True)
    return digest.hexdigest(), size


def publish_file(path: Path, content: bytes) -> str:
    """Publish one execution input and return its SHA-256 digest.

    An existing file is accepted when its bytes already match; a symbolic link
    or different content is a conflict.  New files keep the historical 0600
    mode of the execution-input publisher.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if path.is_symlink() or path.read_bytes() != content:
            raise DomainError("conflict", "Execution input already exists with different content")
        return hashlib.sha256(content).hexdigest()
    publish_once(path, content, mode=0o600, fsync=True)
    return hashlib.sha256(content).hexdigest()

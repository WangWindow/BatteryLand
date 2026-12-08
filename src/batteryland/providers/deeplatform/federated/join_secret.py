"""Short-lived join-secret files for federated client processes.

The F3 controller will create one file per client inside that client's private
run directory, pass its path as ``--join-secret-file`` and delete it once the
client joined or the room was aborted.  The runner only reads the file, so the
controller owns the whole lifetime.  This module is intentionally not wired
into the runner yet.

The file name is fixed and contains no credential.  Creation is an atomic
exclusive ``os.open`` with mode ``0600``; an existing file, a symlink at the
target, a traversing or symlinked directory and an empty secret are refused.
Cleanup is idempotent and unlinks the path without following a symlink.
"""

from __future__ import annotations

import os
import stat
from dataclasses import dataclass
from pathlib import Path

JOIN_SECRET_FILENAME = "join-secret"


class JoinSecretError(Exception):
    """A join-secret file could not be created, validated or removed safely."""


@dataclass(frozen=True, slots=True)
class JoinSecretFile:
    """A join-secret file created by :func:`create_join_secret_file`.

    The caller owns the lifetime.  Use it as a context manager, or call
    :meth:`cleanup` explicitly on success and on abort or error.
    """

    path: Path

    def cleanup(self) -> None:
        """Remove the file; safe to call more than once.

        ``unlink`` removes a symlink itself rather than following it, so a
        replacement symlink cannot make cleanup touch its target.
        """
        self.path.unlink(missing_ok=True)

    def __enter__(self) -> Path:
        return self.path

    def __exit__(self, *exc_info: object) -> None:
        self.cleanup()


def create_join_secret_file(directory: Path, secret: str) -> JoinSecretFile:
    """Create ``directory/join-secret`` atomically with mode ``0600``.

    Args:
        directory: An existing, absolute per-client directory.  Traversing
            components and a symlinked final directory are refused.
        secret: The non-empty join secret.  Leading and trailing whitespace is
            removed, matching the runner's reader.

    Returns:
        A handle whose :meth:`JoinSecretFile.cleanup` removes the file.

    Raises:
        JoinSecretError: If the directory or secret is unsafe, the file already
            exists, or writing or permission setup fails.
    """
    if not isinstance(secret, str) or not secret.strip():
        raise JoinSecretError("join secret must be a non-empty string")
    payload = secret.strip().encode("utf-8")

    folder = Path(directory)
    if not folder.is_absolute():
        raise JoinSecretError(f"join-secret directory must be absolute: {folder}")
    if ".." in folder.parts:
        raise JoinSecretError(f"join-secret directory must not contain '..': {folder}")
    if folder.is_symlink():
        raise JoinSecretError(f"join-secret directory must not be a symlink: {folder}")
    if not folder.is_dir():
        raise JoinSecretError(f"join-secret directory is unavailable: {folder}")

    target = folder / JOIN_SECRET_FILENAME
    if target.is_symlink():
        raise JoinSecretError(f"join-secret path must not be a symlink: {target}")
    if target.exists():
        raise JoinSecretError(f"join-secret file already exists: {target}")

    directory_flags = os.O_RDONLY
    directory_flags |= getattr(os, "O_DIRECTORY", 0)
    directory_flags |= getattr(os, "O_NOFOLLOW", 0)
    try:
        directory_fd = os.open(folder, directory_flags)
    except OSError as exc:
        raise JoinSecretError(f"join-secret directory cannot be opened: {folder}: {exc}") from exc

    file_flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY
    file_flags |= getattr(os, "O_NOFOLLOW", 0)
    try:
        fd = os.open(JOIN_SECRET_FILENAME, file_flags, 0o600, dir_fd=directory_fd)
    except FileExistsError:
        raise JoinSecretError(f"join-secret file already exists: {target}") from None
    except OSError as exc:
        raise JoinSecretError(f"join-secret file cannot be created: {target}: {exc}") from exc
    finally:
        os.close(directory_fd)

    try:
        os.fchmod(fd, 0o600)
        remaining = memoryview(payload)
        while remaining:
            written = os.write(fd, remaining)
            if written <= 0:
                raise OSError("short write")
            remaining = remaining[written:]
        info = os.fstat(fd)
    except OSError as exc:
        os.close(fd)
        target.unlink(missing_ok=True)
        raise JoinSecretError(f"join-secret file cannot be written: {target}: {exc}") from exc
    os.close(fd)

    if stat.S_IMODE(info.st_mode) != 0o600:
        target.unlink(missing_ok=True)
        raise JoinSecretError(f"join-secret file permissions are not 0600: {target}")

    return JoinSecretFile(path=target)


__all__ = ["JOIN_SECRET_FILENAME", "JoinSecretError", "JoinSecretFile", "create_join_secret_file"]

"""Join-secret file helper tests: exclusive creation, modes and cleanup."""

from __future__ import annotations

import os
import stat
from pathlib import Path

import pytest

from batteryland.providers.deeplatform.federated.room import join_secret
from batteryland.providers.deeplatform.federated.room.join_secret import (
    JOIN_SECRET_FILENAME,
    JoinSecretError,
    create_join_secret_file,
)

SECRET = "join-secret-4f9a2c"


def _folder(tmp_path: Path) -> Path:
    folder = tmp_path / "client-1"
    folder.mkdir()
    return folder


def test_creates_file_with_mode_0600_and_without_credentials_in_the_name(
    tmp_path: Path,
) -> None:
    folder = _folder(tmp_path)
    handle = create_join_secret_file(folder, f"  {SECRET}\n")

    try:
        assert handle.path == folder / JOIN_SECRET_FILENAME
        assert handle.path.read_text(encoding="utf-8") == SECRET
        assert stat.S_IMODE(handle.path.stat().st_mode) == 0o600
        assert SECRET not in str(handle.path)
    finally:
        handle.cleanup()


def test_existing_file_is_never_overwritten(tmp_path: Path) -> None:
    folder = _folder(tmp_path)
    target = folder / JOIN_SECRET_FILENAME
    target.write_text("original", encoding="utf-8")
    target.chmod(0o600)

    with pytest.raises(JoinSecretError, match="already exists") as captured:
        create_join_secret_file(folder, SECRET)

    assert SECRET not in str(captured.value)
    assert target.read_text(encoding="utf-8") == "original"
    assert stat.S_IMODE(target.stat().st_mode) == 0o600


@pytest.mark.parametrize("secret", ["", "   ", "\n\t"])
def test_empty_secret_is_refused_without_creating_a_file(
    tmp_path: Path,
    secret: str,
) -> None:
    folder = _folder(tmp_path)

    with pytest.raises(JoinSecretError, match="non-empty"):
        create_join_secret_file(folder, secret)

    assert not (folder / JOIN_SECRET_FILENAME).exists()


@pytest.mark.parametrize("directory", [Path("relative"), Path("/tmp/one/../two")])
def test_relative_or_traversing_directory_is_refused(
    directory: Path,
    tmp_path: Path,
) -> None:
    if not directory.is_absolute():
        with pytest.raises(JoinSecretError, match="absolute"):
            create_join_secret_file(directory, SECRET)
    else:
        with pytest.raises(JoinSecretError, match="contain"):
            create_join_secret_file(directory, SECRET)


def test_symlinked_directory_is_refused(tmp_path: Path) -> None:
    real = tmp_path / "real"
    real.mkdir()
    link = tmp_path / "link"
    link.symlink_to(real, target_is_directory=True)

    with pytest.raises(JoinSecretError, match="symlink"):
        create_join_secret_file(link, SECRET)

    assert not (real / JOIN_SECRET_FILENAME).exists()


def test_symlink_at_the_target_is_refused_without_touching_its_target(
    tmp_path: Path,
) -> None:
    folder = _folder(tmp_path)
    outside = tmp_path / "outside"
    outside.write_text("keep", encoding="utf-8")
    target = folder / JOIN_SECRET_FILENAME
    target.symlink_to(outside)

    with pytest.raises(JoinSecretError, match="symlink"):
        create_join_secret_file(folder, SECRET)

    assert outside.read_text(encoding="utf-8") == "keep"
    assert target.is_symlink()


def test_cleanup_is_idempotent(tmp_path: Path) -> None:
    handle = create_join_secret_file(_folder(tmp_path), SECRET)

    handle.cleanup()
    handle.cleanup()

    assert not handle.path.exists()


def test_context_manager_cleans_up_after_an_error(tmp_path: Path) -> None:
    folder = _folder(tmp_path)

    with pytest.raises(RuntimeError, match="aborted"):
        with create_join_secret_file(folder, SECRET) as path:
            assert path.read_text(encoding="utf-8") == SECRET
            raise RuntimeError("aborted")

    assert not (folder / JOIN_SECRET_FILENAME).exists()


def test_cleanup_removes_a_replacement_symlink_without_touching_its_target(
    tmp_path: Path,
) -> None:
    handle = create_join_secret_file(_folder(tmp_path), SECRET)
    handle.path.unlink()
    outside = tmp_path / "outside"
    outside.write_text("keep", encoding="utf-8")
    handle.path.symlink_to(outside)

    handle.cleanup()

    assert outside.read_text(encoding="utf-8") == "keep"
    assert not handle.path.is_symlink()
    assert not handle.path.exists()


def test_write_failure_removes_the_partial_file(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    folder = _folder(tmp_path)

    def broken_write(fd: int, data: memoryview) -> int:
        raise OSError("disk full")

    monkeypatch.setattr(join_secret.os, "write", broken_write)

    with pytest.raises(JoinSecretError, match="cannot be written"):
        create_join_secret_file(folder, SECRET)

    assert not (folder / JOIN_SECRET_FILENAME).exists()


def test_unavailable_directory_is_refused_without_creating_it(tmp_path: Path) -> None:
    missing = tmp_path / "missing"

    with pytest.raises(JoinSecretError, match="unavailable"):
        create_join_secret_file(missing, SECRET)

    assert not missing.exists()


def test_created_file_is_a_regular_file(tmp_path: Path) -> None:
    handle = create_join_secret_file(_folder(tmp_path), SECRET)

    try:
        assert not handle.path.is_symlink()
        assert stat.S_ISREG(os.stat(handle.path, follow_symlinks=False).st_mode)
    finally:
        handle.cleanup()

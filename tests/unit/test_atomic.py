"""Atomic publication keeps the old target intact and refuses silent overwrites."""

import hashlib
from io import BytesIO

import pytest

from batteryland.common.atomic import (
    atomic_replace,
    atomic_replace_path,
    copy_hashed,
    publish_once,
)
from batteryland.common.errors import DomainError


def test_replace_is_atomic_on_failure(tmp_path):
    target = tmp_path / "value.bin"
    target.write_bytes(b"original")

    with pytest.raises(RuntimeError):
        with atomic_replace(target) as stream:
            stream.write(b"partial")
            raise RuntimeError("write failed")

    assert target.read_bytes() == b"original"
    assert [path.name for path in tmp_path.iterdir()] == ["value.bin"]


def test_replace_path_cleans_up_on_failure(tmp_path):
    target = tmp_path / "weights.bin"
    target.write_bytes(b"original")

    with pytest.raises(RuntimeError):
        with atomic_replace_path(target) as temporary:
            temporary.write_bytes(b"partial")
            raise RuntimeError("write failed")

    assert target.read_bytes() == b"original"
    assert [path.name for path in tmp_path.iterdir()] == ["weights.bin"]


def test_replace_path_publishes_a_path_based_writer(tmp_path):
    target = tmp_path / "weights.bin"
    target.write_bytes(b"original")

    with atomic_replace_path(target) as temporary:
        temporary.write_bytes(b"replacement")

    assert target.read_bytes() == b"replacement"
    assert [path.name for path in tmp_path.iterdir()] == ["weights.bin"]


def test_publish_once_refuses_to_overwrite(tmp_path):
    target = tmp_path / "once.bin"
    target.write_bytes(b"first")

    with pytest.raises(FileExistsError):
        publish_once(target, b"second")

    assert target.read_bytes() == b"first"
    assert [path.name for path in tmp_path.iterdir()] == ["once.bin"]


def test_hashed_copy_reports_digest_and_size(tmp_path):
    target = tmp_path / "upload.bin"

    digest, size = copy_hashed(BytesIO(b"battery"), target)

    assert digest == hashlib.sha256(b"battery").hexdigest()
    assert size == 7
    assert target.read_bytes() == b"battery"


def test_hashed_copy_enforces_the_limit_before_linking(tmp_path):
    target = tmp_path / "upload.bin"

    with pytest.raises(DomainError, match="size limit"):
        copy_hashed(BytesIO(b"too large"), target, limit=4)

    assert not target.exists()
    assert list(tmp_path.iterdir()) == []


def test_hashed_copy_rejects_an_empty_measured_upload(tmp_path):
    target = tmp_path / "upload.bin"

    with pytest.raises(DomainError, match="must not be empty"):
        copy_hashed(BytesIO(b""), target, limit=4)

    assert not target.exists()

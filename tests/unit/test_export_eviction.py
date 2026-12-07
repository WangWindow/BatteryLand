"""The exports directory is a cache: age and size limits, never active downloads."""

import os
from pathlib import Path

from batteryland.experiments.artifacts.export.service import evict_export_cache


def write_export(root: Path, name: str, size: int, mtime: float) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    path = root / name
    path.write_bytes(b"x" * size)
    os.utime(path, (mtime, mtime))
    return path


def test_age_eviction_keeps_fresh_and_recent_files(tmp_path: Path):
    old = write_export(tmp_path, "old.zip", 10, 1000)
    recent = write_export(tmp_path, "recent.zip", 10, 1950)

    removed = evict_export_cache(
        tmp_path,
        ttl_seconds=500,
        max_bytes=0,
        fresh_seconds=0,
        now=2000,
    )

    assert removed == ["old.zip"]
    assert not old.exists()
    assert recent.exists()


def test_fresh_file_is_kept_even_when_older_than_the_ttl(tmp_path: Path):
    just_written = write_export(tmp_path, "download.zip", 10, 1990)

    removed = evict_export_cache(
        tmp_path,
        ttl_seconds=1,
        max_bytes=0,
        fresh_seconds=300,
        now=2000,
    )

    assert removed == []
    assert just_written.exists()


def test_size_budget_evicts_oldest_first_and_never_a_lease(tmp_path: Path):
    oldest = write_export(tmp_path, "a.zip", 100, 100)
    leased = write_export(tmp_path, "b.zip", 100, 200)
    newest = write_export(tmp_path, "c.zip", 100, 300)

    removed = evict_export_cache(
        tmp_path,
        ttl_seconds=0,
        max_bytes=250,
        protected={leased},
        fresh_seconds=0,
        now=1000,
    )

    assert removed == ["a.zip"]
    assert not oldest.exists()
    assert leased.exists() and newest.exists()


def test_a_zero_budget_disables_the_size_limit(tmp_path: Path):
    first = write_export(tmp_path, "a.zip", 100, 100)
    second = write_export(tmp_path, "b.zip", 100, 200)

    assert evict_export_cache(tmp_path, ttl_seconds=0, max_bytes=0, fresh_seconds=0, now=1000) == []
    assert first.exists() and second.exists()


def test_non_zip_and_work_files_are_ignored(tmp_path: Path):
    work = tmp_path / ".work"
    work.mkdir()
    (work / "partial.zip").write_bytes(b"x")
    notes = write_export(tmp_path, "notes.txt", 10, 0)

    assert evict_export_cache(tmp_path, ttl_seconds=1, max_bytes=1, fresh_seconds=0, now=1000) == []
    assert notes.exists()
    assert (work / "partial.zip").exists()

"""Cleanup policies are data; one executor applies them without losing leases or references."""

import os
from dataclasses import replace
from pathlib import Path

from batteryland.providers.deeplatform.gateway import DeeplatformGateway
from batteryland.providers.deeplatform.provider.identity import PROVIDER_COMMIT
from batteryland.storage.pruning import (
    EXPORT_CACHE,
    RUNTIME_REVISIONS,
    configured_export_cache,
    execute,
)
from batteryland.storage.roots import StorageRoots


def write_export(root: Path, name: str, size: int, mtime: float) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    path = root / name
    path.write_bytes(b"x" * size)
    os.utime(path, (mtime, mtime))
    return path


def export_policy(*, ttl: int, max_bytes: int, fresh: int = 0):
    return replace(EXPORT_CACHE, max_age_seconds=ttl, max_bytes=max_bytes, fresh_seconds=fresh)


def test_age_eviction_keeps_fresh_and_recent_files(tmp_path: Path):
    roots = StorageRoots(tmp_path)
    old = write_export(roots.exports, "old.zip", 10, 1000)
    recent = write_export(roots.exports, "recent.zip", 10, 1950)

    removed = execute(export_policy(ttl=500, max_bytes=0), roots, now=2000)

    assert removed == ["old.zip"]
    assert not old.exists()
    assert recent.exists()


def test_fresh_file_is_kept_even_when_older_than_the_ttl(tmp_path: Path):
    roots = StorageRoots(tmp_path)
    just_written = write_export(roots.exports, "download.zip", 10, 1990)

    removed = execute(export_policy(ttl=1, max_bytes=0, fresh=300), roots, now=2000)

    assert removed == []
    assert just_written.exists()


def test_size_budget_evicts_oldest_first_and_never_a_lease(tmp_path: Path):
    roots = StorageRoots(tmp_path)
    oldest = write_export(roots.exports, "a.zip", 100, 100)
    leased = write_export(roots.exports, "b.zip", 100, 200)
    newest = write_export(roots.exports, "c.zip", 100, 300)

    removed = execute(
        export_policy(ttl=0, max_bytes=250),
        roots,
        protected={leased},
        now=1000,
    )

    assert removed == ["a.zip"]
    assert not oldest.exists()
    assert leased.exists() and newest.exists()


def test_a_zero_budget_disables_the_size_limit(tmp_path: Path):
    roots = StorageRoots(tmp_path)
    first = write_export(roots.exports, "a.zip", 100, 100)
    second = write_export(roots.exports, "b.zip", 100, 200)

    assert execute(export_policy(ttl=0, max_bytes=0), roots, now=1000) == []
    assert first.exists() and second.exists()


def test_non_zip_and_work_files_are_ignored(tmp_path: Path):
    roots = StorageRoots(tmp_path)
    work = roots.exports / ".work"
    work.mkdir(parents=True)
    (work / "partial.zip").write_bytes(b"x")
    notes = write_export(roots.exports, "notes.txt", 10, 0)
    hidden = write_export(roots.exports, ".zip", 10, 0)

    assert execute(export_policy(ttl=1, max_bytes=1), roots, now=1000) == []
    assert notes.exists()
    assert hidden.exists()
    assert (work / "partial.zip").exists()


def test_export_policy_data_keeps_the_endpoint_settings():
    policy = configured_export_cache(600, 1024)

    assert policy.name == "export-cache"
    assert policy.root == "exports"
    assert policy.kind == "file"
    assert policy.max_age_seconds == 600
    assert policy.max_bytes == 1024
    assert policy.fresh_seconds > 0


def revision(root: Path, name: str) -> Path:
    path = root / name
    path.mkdir(parents=True)
    (path / "marker.txt").write_text(name, encoding="utf-8")
    return path


def runtime_roots(tmp_path: Path) -> StorageRoots:
    return StorageRoots(tmp_path)


def test_prune_keeps_active_referenced_and_previous_revisions(tmp_path: Path):
    roots = runtime_roots(tmp_path)
    active = revision(roots.training_plugins, "active")
    referenced = revision(roots.training_plugins, "referenced")
    previous = revision(roots.training_plugins, "previous")
    stale = revision(roots.training_plugins, "stale")
    other = revision(roots.training_plugins, "other")

    removed = execute(
        RUNTIME_REVISIONS,
        roots,
        referenced={"referenced"},
        active="active",
        previous="previous",
    )

    assert removed == ["other", "stale"]
    assert active.is_dir() and referenced.is_dir() and previous.is_dir()
    assert not stale.exists() and not other.exists()


def test_prune_never_follows_symlinks_or_removes_files(tmp_path: Path):
    roots = runtime_roots(tmp_path)
    revision(roots.training_plugins, "active")
    file_entry = roots.training_plugins / "README"
    file_entry.write_text("not a revision", encoding="utf-8")
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep", encoding="utf-8")
    link = roots.training_plugins / "linked"
    link.symlink_to(outside, target_is_directory=True)

    removed = execute(RUNTIME_REVISIONS, roots, active="active")

    assert removed == []
    assert file_entry.is_file()
    assert link.is_symlink() and (outside / "keep.txt").is_file()


def test_runtime_policy_data_is_reference_driven():
    assert RUNTIME_REVISIONS.name == "runtime-revisions"
    assert RUNTIME_REVISIONS.root == "training_plugins"
    assert RUNTIME_REVISIONS.kind == "directory"
    assert RUNTIME_REVISIONS.keep_active
    assert RUNTIME_REVISIONS.keep_previous
    assert RUNTIME_REVISIONS.keep_referenced
    assert RUNTIME_REVISIONS.by_reference
    assert RUNTIME_REVISIONS.max_age_seconds == 0


class Previous:
    previous_revision: str | None = None


def gateway(roots: StorageRoots, previous: str | None = None) -> DeeplatformGateway:
    value = object.__new__(DeeplatformGateway)
    value.roots = roots
    value.plugin_root = roots.training_plugins
    value._runtime_ready = True
    value._startup_notes = []
    value._seeder = Previous()
    value._seeder.previous_revision = previous
    return value


def test_gateway_prune_runtime_keeps_the_previous_revision_and_reports(tmp_path: Path):
    roots = runtime_roots(tmp_path)
    active = revision(roots.training_plugins, PROVIDER_COMMIT)
    referenced = revision(roots.training_plugins, "referenced")
    previous = revision(roots.training_plugins, "previous")
    stale = revision(roots.training_plugins, "stale")
    service = gateway(roots, previous="previous")

    removed = service.prune_runtime({"referenced"})

    assert removed == ["stale"]
    assert active.is_dir() and referenced.is_dir() and previous.is_dir()
    assert not stale.exists()
    assert service._startup_notes == ["pruned runtime revisions: stale"]


def test_gateway_prune_runtime_does_nothing_before_the_runtime_is_ready(tmp_path: Path):
    roots = runtime_roots(tmp_path)
    stale = revision(roots.training_plugins, "stale")
    service = gateway(roots)
    service._runtime_ready = False

    assert service.prune_runtime({"referenced"}) == []
    assert stale.is_dir()
    assert service._startup_notes == []

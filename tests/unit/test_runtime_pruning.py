"""Runtime revisions are pruned by reference, never by name alone."""

from pathlib import Path

from batteryland.providers.deeplatform.gateway import DeeplatformGateway
from batteryland.providers.deeplatform.provider.identity import PROVIDER_COMMIT
from batteryland.providers.deeplatform.provider.seeds import prune_runtimes


def revision(root: Path, name: str) -> Path:
    path = root / name
    path.mkdir(parents=True)
    (path / "marker.txt").write_text(name, encoding="utf-8")
    return path


def test_prune_keeps_active_referenced_and_previous_revisions(tmp_path: Path):
    plugins = tmp_path / "plugins"
    active = revision(plugins, "active")
    referenced = revision(plugins, "referenced")
    previous = revision(plugins, "previous")
    stale = revision(plugins, "stale")
    other = revision(plugins, "other")

    removed = prune_runtimes(
        plugins,
        active="active",
        keep={"referenced", "previous"},
    )

    assert removed == ["other", "stale"]
    assert active.is_dir() and referenced.is_dir() and previous.is_dir()
    assert not stale.exists() and not other.exists()


def test_prune_never_follows_symlinks_or_removes_files(tmp_path: Path):
    plugins = tmp_path / "plugins"
    revision(plugins, "active")
    file_entry = plugins / "README"
    file_entry.write_text("not a revision", encoding="utf-8")
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "keep.txt").write_text("keep", encoding="utf-8")
    link = plugins / "linked"
    link.symlink_to(outside, target_is_directory=True)

    removed = prune_runtimes(plugins, active="active")

    assert removed == []
    assert file_entry.is_file()
    assert link.is_symlink() and (outside / "keep.txt").is_file()


class Previous:
    previous_revision: str | None = None


def gateway(plugins: Path, previous: str | None = None) -> DeeplatformGateway:
    value = object.__new__(DeeplatformGateway)
    value.plugin_root = plugins
    value._runtime_ready = True
    value._startup_notes = []
    value._seeder = Previous()
    value._seeder.previous_revision = previous
    return value


def test_gateway_prune_runtime_keeps_the_previous_revision_and_reports(tmp_path: Path):
    plugins = tmp_path / "plugins"
    active = revision(plugins, PROVIDER_COMMIT)
    referenced = revision(plugins, "referenced")
    previous = revision(plugins, "previous")
    stale = revision(plugins, "stale")
    service = gateway(plugins, previous="previous")

    removed = service.prune_runtime({"referenced"})

    assert removed == ["stale"]
    assert active.is_dir() and referenced.is_dir() and previous.is_dir()
    assert not stale.exists()
    assert service._startup_notes == ["pruned runtime revisions: stale"]


def test_gateway_prune_runtime_does_nothing_before_the_runtime_is_ready(tmp_path: Path):
    plugins = tmp_path / "plugins"
    stale = revision(plugins, "stale")
    service = gateway(plugins)
    service._runtime_ready = False

    assert service.prune_runtime({"referenced"}) == []
    assert stale.is_dir()
    assert service._startup_notes == []

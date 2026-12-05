import json
import shutil
import subprocess
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from dataclasses import replace
from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.experiments.artifacts.service import ArtifactService
from batteryland.experiments.training import gateway as gateway_module
from batteryland.experiments.training.gateway import PROVIDER_COMMIT, DeeplatformGateway
from batteryland.experiments.training.plugin_runtime import initialize_runtime, runtime_directory

ROOT = Path(__file__).resolve().parents[2]
CATALOG = {
    "schema_version": 1,
    "scopes": [
        {
            "scope": "model",
            "types": [
                {"scope": "model", "type": "cpmlp", "params": []},
                {"scope": "model", "type": "seq", "params": []},
            ],
        },
        {
            "scope": "task",
            "types": [{"scope": "task", "type": "mytask", "params": []}],
        },
    ],
}


def git(repo: Path, *arguments: str) -> str:
    result = subprocess.run(
        ["git", "-C", str(repo), *arguments],
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout.strip()


def repository(tmp_path: Path) -> tuple[Path, str]:
    repo = tmp_path / "provider"
    repo.mkdir()
    git(repo, "init", "-q")
    git(repo, "config", "user.email", "provider@example.com")
    git(repo, "config", "user.name", "Provider Test")
    (repo / "components").mkdir()
    (repo / "components/model.py").write_text("class Model: pass\n", encoding="utf-8")
    git(repo, "add", "components/model.py")
    git(repo, "commit", "-qm", "initial")
    return repo, git(repo, "rev-parse", "HEAD")


def test_provider_pin_matches_superproject_gitlink_and_checkout():
    assert git(ROOT / "src/deeplatform", "rev-parse", "HEAD") == PROVIDER_COMMIT
    tree = subprocess.run(
        ["git", "-C", str(ROOT), "ls-tree", "HEAD", "src/deeplatform"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split()
    if tree[2] == PROVIDER_COMMIT:
        return
    # A lane worktree may check out the new provider commit before the
    # superproject gitlink is committed.  That uncommitted state is allowed;
    # a committed tree with a stale gitlink still fails because the checkout
    # made by CI matches the stale pointer and the first assertion above.
    difference = subprocess.run(
        ["git", "-C", str(ROOT), "diff", "--raw", "--", "src/deeplatform"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    assert difference, "Provider commit differs from the committed submodule gitlink"


def test_provider_identity_rejects_mismatch_then_accepts_matching_clean_checkout(
    tmp_path, settings, monkeypatch
):
    repo, commit = repository(tmp_path)
    gateway = DeeplatformGateway(replace(settings, provider_root=repo))
    monkeypatch.setattr(gateway_module, "PROVIDER_COMMIT", "0" * 40)
    with pytest.raises(DomainError) as mismatch:
        gateway.identity()
    assert mismatch.value.symbol == "integration_precondition_failed"

    monkeypatch.setattr(gateway_module, "PROVIDER_COMMIT", commit)
    assert gateway.identity() == commit


def test_provider_identity_rejects_tracked_edits_and_seeded_untracked_sources(
    tmp_path, settings, monkeypatch
):
    repo, commit = repository(tmp_path)
    gateway = DeeplatformGateway(replace(settings, provider_root=repo))
    monkeypatch.setattr(gateway_module, "PROVIDER_COMMIT", commit)

    (repo / "components/model.py").write_text("class Model: changed\n", encoding="utf-8")
    with pytest.raises(DomainError):
        gateway.identity()
    git(repo, "checkout", "--", "components/model.py")

    (repo / "components/extra.py").write_text("class Extra: pass\n", encoding="utf-8")
    with pytest.raises(DomainError):
        gateway.identity()
    (repo / "components/extra.py").unlink()

    (repo / "examples").mkdir()
    (repo / "examples/extra.py").write_text("class Example: pass\n", encoding="utf-8")
    assert gateway.identity() == commit

    for folder in ("core", "frame"):
        (repo / folder).mkdir()
        shadow = repo / folder / "shadow.py"
        shadow.write_text("value = 1\n", encoding="utf-8")
        with pytest.raises(DomainError):
            gateway.identity()
        shadow.unlink()

    (repo / "components/__pycache__").mkdir()
    (repo / "components/__pycache__/cached.py").write_text("cached\n", encoding="utf-8")
    assert gateway.identity() == commit


@pytest.fixture
def catalog_gateway(settings, monkeypatch):
    gateway = DeeplatformGateway(settings)
    monkeypatch.setattr(gateway, "identity", lambda: PROVIDER_COMMIT)
    monkeypatch.setattr(gateway, "_ensure_runtime", lambda: None)
    (gateway.runtime / "components").mkdir(parents=True)
    (gateway.runtime / "task").mkdir(parents=True)
    calls = []
    guard = threading.Lock()

    def control(operation, arguments, *, verify=True):
        with guard:
            calls.append((operation, deepcopy(arguments)))
        if operation == "inspect":
            return [
                {
                    "scope": "model",
                    "type": "cpmlp",
                    "path": "components/models/cpmlp.py",
                    "source_hash": "builtin",
                    "origin": "builtin",
                }
            ]
        if operation == "catalog":
            time.sleep(0.02)
            return deepcopy(CATALOG)
        if operation == "upload":
            return {
                "activation": "next_experiment",
                "sha256": "0" * 64,
                "components": [{"scope": "model", "type": "fresh"}],
            }
        raise AssertionError(f"Unexpected operation: {operation}")

    monkeypatch.setattr(gateway, "_control", control)
    return gateway, calls


class MemoryUnits:
    """Minimal unit of work that counts database handoffs for cache tests."""

    def __init__(self) -> None:
        self.opened = 0
        self.sync_calls = 0
        self.artifacts = self

    def __call__(self):
        self.opened += 1
        return self

    def __enter__(self):
        return self

    def __exit__(self, *arguments):
        return False

    def sync_components(self, values):
        self.sync_calls += 1
        return [value | {"id": f"{value['scope']}-{value['type']}"} for value in values]


def test_warm_component_listing_avoids_database_and_worker_work(catalog_gateway):
    gateway, calls = catalog_gateway
    units = MemoryUnits()
    service = ArtifactService(units, gateway, None, 1024)

    first = service.components()
    assert units.opened == 1 and units.sync_calls == 1
    opened = units.opened
    assert service.components() == first
    assert units.opened == opened
    assert [operation for operation, _ in calls] == ["inspect"]


def test_warm_schema_avoids_database_and_worker_work(catalog_gateway):
    gateway, calls = catalog_gateway
    units = MemoryUnits()
    service = ArtifactService(units, gateway, None, 1024)

    first = service.schema("model", "cpmlp")
    assert units.opened == 1 and units.sync_calls == 1
    assert [operation for operation, _ in calls] == ["inspect", "catalog"]
    assert service.schema("model", "cpmlp") == first
    assert units.opened == 1
    assert [operation for operation, _ in calls] == ["inspect", "catalog"]


def test_arbitrary_scope_filters_do_not_add_cache_entries(catalog_gateway):
    gateway, _ = catalog_gateway
    units = MemoryUnits()
    service = ArtifactService(units, gateway, None, 1024)

    assert service.components("model")[0]["type"] == "cpmlp"
    opened = units.opened
    assert service.components("unknown") == []
    assert service.components("UNKNOWN") == []
    assert units.opened == opened


def test_components_listing_stays_static_and_does_not_build_the_catalog(catalog_gateway):
    gateway, calls = catalog_gateway
    values = gateway.components()
    assert values[0]["type"] == "cpmlp"
    assert [operation for operation, _ in calls] == ["inspect"]


def test_batch_catalog_is_reused_across_schema_queries(catalog_gateway):
    gateway, calls = catalog_gateway
    assert gateway.schema("model", "cpmlp")["type"] == "cpmlp"
    assert gateway.schema("Task", "MYTASK")["type"] == "mytask"
    assert gateway.schema("model", "seq")["type"] == "seq"
    catalog_calls = [arguments for operation, arguments in calls if operation == "catalog"]
    assert catalog_calls == [{}]


def test_source_change_invalidates_the_catalog_snapshot(catalog_gateway):
    gateway, calls = catalog_gateway
    gateway.schema("model", "cpmlp")
    (gateway.runtime / "components" / "added.py").write_text("class Added: pass\n")
    gateway.schema("model", "cpmlp")
    assert [operation for operation, _ in calls].count("catalog") == 2


def test_upload_invalidates_the_catalog_snapshot(catalog_gateway):
    gateway, calls = catalog_gateway
    gateway.schema("model", "cpmlp")
    gateway.upload("model", "fresh.py", b"class Fresh: pass\n")
    gateway.schema("model", "cpmlp")
    assert [operation for operation, _ in calls].count("catalog") == 2


def test_failed_catalog_build_can_be_retried(catalog_gateway, monkeypatch):
    gateway, _ = catalog_gateway
    control = gateway._control
    attempts = []

    def fail_once(operation, arguments, *, verify=True):
        if operation == "catalog":
            attempts.append(operation)
            if len(attempts) == 1:
                raise DomainError("provider_unavailable", "Temporary catalog failure")
        return control(operation, arguments, verify=verify)

    monkeypatch.setattr(gateway, "_control", fail_once)
    with pytest.raises(DomainError):
        gateway.schema("model", "cpmlp")
    assert gateway.schema("model", "cpmlp")["type"] == "cpmlp"
    assert attempts == ["catalog", "catalog"]


def test_concurrent_cold_schema_queries_share_one_catalog_build(catalog_gateway):
    gateway, calls = catalog_gateway
    barrier = threading.Barrier(3)

    def query(key):
        barrier.wait(timeout=5)
        return gateway.schema(*key)

    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(query, [("model", "cpmlp"), ("model", "seq"), ("task", "mytask")]))
    assert {value["type"] for value in results} == {"cpmlp", "seq", "mytask"}
    assert [operation for operation, _ in calls].count("catalog") == 1


def test_static_listing_is_not_blocked_by_a_cold_catalog_build(catalog_gateway, monkeypatch):
    gateway, _ = catalog_gateway
    started = threading.Event()
    release = threading.Event()
    control = gateway._control

    def slow_catalog(operation, arguments, *, verify=True):
        if operation == "catalog":
            started.set()
            assert release.wait(timeout=5)
        return control(operation, arguments, verify=verify)

    monkeypatch.setattr(gateway, "_control", slow_catalog)
    with ThreadPoolExecutor(max_workers=1) as pool:
        future = pool.submit(gateway.schema, "model", "cpmlp")
        assert started.wait(timeout=5)
        started_at = time.monotonic()
        assert gateway.components()
        assert time.monotonic() - started_at < 1
        release.set()
        assert future.result(timeout=5)["type"] == "cpmlp"


def test_catalog_build_is_discarded_when_sources_change_mid_flight(catalog_gateway, monkeypatch):
    gateway, _ = catalog_gateway
    control = gateway._control
    builds = []

    def changing_catalog(operation, arguments, *, verify=True):
        if operation == "catalog":
            builds.append(operation)
            if len(builds) == 1:
                (gateway.runtime / "components" / "late.py").write_text("class Late: pass\n")
        return control(operation, arguments, verify=verify)

    monkeypatch.setattr(gateway, "_control", changing_catalog)
    assert gateway.schema("model", "cpmlp")["type"] == "cpmlp"
    assert builds == ["catalog", "catalog"]
    gateway.schema("model", "cpmlp")
    assert builds == ["catalog", "catalog"]


def test_warm_operations_check_provider_identity_once_per_call(catalog_gateway, monkeypatch):
    gateway, _ = catalog_gateway
    checks = []
    monkeypatch.setattr(
        gateway, "identity", lambda: checks.append(PROVIDER_COMMIT) or PROVIDER_COMMIT
    )
    gateway.schema("model", "cpmlp")
    gateway.schema("model", "cpmlp")
    gateway.components()
    gateway.components()
    assert checks == [PROVIDER_COMMIT] * 4


def upload(runtime: Path, relative: str, content: bytes) -> Path:
    path = runtime / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content)
    return path


def test_uploads_follow_the_previous_active_revision_on_pin_bump(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    next_commit = "3" * 40
    initialize_runtime(settings.provider_root, root, old_commit)
    legacy_upload = upload(root, "components/uploaded/model/custom.py", b"legacy bytes\n")
    legacy_manifest = (root / ".batteryland-runtime.json").read_bytes()

    active = runtime_directory(root, new_commit)
    initialize_runtime(settings.provider_root, active, new_commit, legacy_runtime=root)
    relative = "components/uploaded/model/custom.py"
    assert (active / relative).read_bytes() == b"legacy bytes\n"
    assert (root / ".batteryland-active-runtime").read_text() == new_commit
    assert (root / ".batteryland-runtime.json").read_bytes() == legacy_manifest
    assert legacy_upload.read_bytes() == b"legacy bytes\n"

    edited = b"operator edited the active upload\n"
    upload(active, relative, edited)
    initialize_runtime(settings.provider_root, active, new_commit, legacy_runtime=root)
    assert (active / relative).read_bytes() == edited
    extra = upload(active, "components/uploaded/model/extra.py", b"extra\n")

    following = runtime_directory(root, next_commit)
    initialize_runtime(settings.provider_root, following, next_commit, legacy_runtime=root)
    assert (following / relative).read_bytes() == edited
    assert (following / "components/uploaded/model/extra.py").read_bytes() == extra.read_bytes()
    assert legacy_upload.read_bytes() == b"legacy bytes\n"
    assert (root / ".batteryland-active-runtime").read_text() == next_commit


def test_conflicting_upload_is_rejected_without_overwriting_either_runtime(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    initialize_runtime(settings.provider_root, root, old_commit)
    legacy_upload = upload(root, "components/uploaded/model/custom.py", b"legacy bytes\n")

    active = runtime_directory(root, new_commit)
    existing = upload(active, "components/uploaded/model/custom.py", b"newer bytes\n")
    with pytest.raises(DomainError) as conflict:
        initialize_runtime(settings.provider_root, active, new_commit, legacy_runtime=root)
    assert conflict.value.symbol == "conflict"
    assert existing.read_bytes() == b"newer bytes\n"
    assert legacy_upload.read_bytes() == b"legacy bytes\n"
    assert not (active / ".batteryland-runtime.json").exists()


def test_missing_previous_active_revision_requires_explicit_migration(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    next_commit = "3" * 40
    initialize_runtime(settings.provider_root, root, old_commit)
    upload(root, "components/uploaded/model/custom.py", b"legacy bytes\n")
    active = runtime_directory(root, new_commit)
    initialize_runtime(settings.provider_root, active, new_commit, legacy_runtime=root)

    shutil.rmtree(active)
    with pytest.raises(DomainError, match="migrate"):
        initialize_runtime(
            settings.provider_root,
            runtime_directory(root, next_commit),
            next_commit,
            legacy_runtime=root,
        )


def test_symbolic_link_uploads_and_runtime_directories_are_rejected(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    initialize_runtime(settings.provider_root, root, old_commit)
    outside = tmp_path / "outside.py"
    outside.write_bytes(b"outside\n")
    link = root / "components/uploaded/model/linked.py"
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(outside)

    with pytest.raises(DomainError) as source_link:
        initialize_runtime(
            settings.provider_root,
            runtime_directory(root, new_commit),
            new_commit,
            legacy_runtime=root,
        )
    assert source_link.value.symbol == "needs_reconciliation"

    clean_root = tmp_path / "clean"
    initialize_runtime(settings.provider_root, clean_root, old_commit)
    target = runtime_directory(clean_root, new_commit)
    target.mkdir(parents=True)
    escaped = tmp_path / "escaped"
    escaped.mkdir()
    (target / "components").symlink_to(escaped)
    with pytest.raises(DomainError) as destination_link:
        initialize_runtime(settings.provider_root, target, new_commit, legacy_runtime=clean_root)
    assert destination_link.value.symbol == "needs_reconciliation"
    assert not any(escaped.iterdir())


def test_fresh_runtime_preserves_local_edits_when_later_migrating_uploads(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    target = runtime_directory(root, new_commit)
    initialize_runtime(settings.provider_root, target, new_commit)
    base = target / "components/datafactory/BatteryLifeDataset.py"
    base.write_text("operator edited seed\n", encoding="utf-8")

    initialize_runtime(settings.provider_root, root, old_commit)
    upload(root, "components/uploaded/model/custom.py", b"legacy bytes\n")
    initialize_runtime(settings.provider_root, target, new_commit, legacy_runtime=root)

    assert (target / "components/uploaded/model/custom.py").read_bytes() == b"legacy bytes\n"
    assert base.read_text(encoding="utf-8") == "operator edited seed\n"


def test_runtime_manifest_records_migrated_uploads(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    initialize_runtime(settings.provider_root, root, old_commit)
    upload(root, "components/uploaded/model/custom.py", b"legacy bytes\n")
    active = runtime_directory(root, new_commit)
    initialize_runtime(settings.provider_root, active, new_commit, legacy_runtime=root)

    manifest = json.loads((active / ".batteryland-runtime.json").read_text())
    entry = next(
        item
        for item in manifest["files"]
        if item["path"] == str(active / "components/uploaded/model/custom.py")
    )
    assert entry["status"] == "migrated"

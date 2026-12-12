import json
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
from typing import Any, cast

import pytest

from batteryland.app.config import Settings
from batteryland.common.errors import DomainError
from batteryland.experiments.artifacts.service import ArtifactService
from batteryland.providers.deeplatform.gateway import PROVIDER_COMMIT, DeeplatformGateway
from batteryland.providers.deeplatform.provider import operations
from batteryland.providers.deeplatform.provider.control import ControlChannel
from batteryland.providers.deeplatform.provider.seeds import initialize_runtime, runtime_directory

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
        ["git", "-C", str(repo.resolve()), *arguments],
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout.strip()


def provider_copy(tmp_path: Path) -> Path:
    """Copy the provider without git metadata, as a relocated install would."""
    destination = tmp_path / "provider-copy"
    shutil.copytree(
        ROOT / "src/deeplatform",
        destination,
        ignore=shutil.ignore_patterns(".git", "__pycache__", "*.pyc"),
    )
    assert not (destination / ".git").exists()
    return destination


def test_provider_pin_matches_superproject_gitlink():
    tree = subprocess.run(
        ["git", "-C", str(ROOT), "ls-tree", "HEAD", "src/deeplatform"],
        capture_output=True,
        text=True,
        check=True,
    ).stdout.split()
    assert tree[2] == PROVIDER_COMMIT, "Provider manifest revision differs from the gitlink"
    # A plain checkout has no git metadata; when it does, it must agree too.
    if (ROOT / "src/deeplatform" / ".git").exists():
        assert git(ROOT / "src/deeplatform", "rev-parse", "HEAD") == PROVIDER_COMMIT


def test_provider_identity_accepts_a_plain_copy_without_git(tmp_path, settings):
    provider = provider_copy(tmp_path)
    gateway = DeeplatformGateway(replace(settings, provider_root=provider))
    assert gateway.identity() == PROVIDER_COMMIT


def test_provider_identity_refuses_a_modified_file_and_names_it(tmp_path, settings):
    provider = provider_copy(tmp_path)
    gateway = DeeplatformGateway(replace(settings, provider_root=provider))
    assert gateway.identity() == PROVIDER_COMMIT

    changed = provider / "components/datafactory/BatteryLifeDataset.py"
    changed.write_bytes(changed.read_bytes() + b"\n# local drift\n")
    with pytest.raises(DomainError) as error:
        gateway.identity()
    assert error.value.symbol == "integration_precondition_failed"
    assert "components/datafactory/BatteryLifeDataset.py" in error.value.message
    assert "modified:" in error.value.message


def test_provider_identity_refuses_extra_files_in_covered_folders(tmp_path, settings):
    provider = provider_copy(tmp_path)
    gateway = DeeplatformGateway(replace(settings, provider_root=provider))

    (provider / "components/extra.py").write_text("class Extra: pass\n", encoding="utf-8")
    with pytest.raises(DomainError) as component_error:
        gateway.identity()
    assert "components/extra.py" in component_error.value.message

    (provider / "components/extra.py").unlink()
    (provider / "core/shadow.py").write_text("value = 1\n", encoding="utf-8")
    with pytest.raises(DomainError) as core_error:
        gateway.identity()
    assert "core/shadow.py" in core_error.value.message

    (provider / "core/shadow.py").unlink()
    (provider / "examples").mkdir(exist_ok=True)
    (provider / "examples/local_extra.py").write_text("class Example: pass\n", encoding="utf-8")
    (provider / "components/__pycache__").mkdir()
    (provider / "components/__pycache__/cached.py").write_text("cached\n", encoding="utf-8")
    assert gateway.identity() == PROVIDER_COMMIT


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
    service = ArtifactService(units, gateway, cast(Any, None))

    first = service.components()
    assert units.opened == 1 and units.sync_calls == 1
    opened = units.opened
    assert service.components() == first
    assert units.opened == opened
    assert [operation for operation, _ in calls] == ["inspect"]


def test_warm_schema_avoids_database_and_worker_work(catalog_gateway):
    gateway, calls = catalog_gateway
    units = MemoryUnits()
    service = ArtifactService(units, gateway, cast(Any, None))

    first = service.schema("model", "cpmlp")
    assert units.opened == 1 and units.sync_calls == 1
    assert [operation for operation, _ in calls] == ["inspect", "catalog"]
    assert service.schema("model", "cpmlp") == first
    assert units.opened == 1
    assert [operation for operation, _ in calls] == ["inspect", "catalog"]


def test_arbitrary_scope_filters_do_not_add_cache_entries(catalog_gateway):
    gateway, _ = catalog_gateway
    units = MemoryUnits()
    service = ArtifactService(units, gateway, cast(Any, None))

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
    old = runtime_directory(root, old_commit)
    initialize_runtime(settings.provider_root, old, old_commit, plugins_root=root)
    legacy_upload = upload(old, "components/uploaded/model/custom.py", b"legacy bytes\n")
    old_manifest = (old / ".batteryland-runtime.json").read_bytes()

    active = runtime_directory(root, new_commit)
    initialize_runtime(settings.provider_root, active, new_commit, plugins_root=root)
    relative = "components/uploaded/model/custom.py"
    assert (active / relative).read_bytes() == b"legacy bytes\n"
    assert (root / ".batteryland-active-runtime").read_text() == new_commit
    assert (old / ".batteryland-runtime.json").read_bytes() == old_manifest
    assert legacy_upload.read_bytes() == b"legacy bytes\n"

    edited = b"operator edited the active upload\n"
    upload(active, relative, edited)
    initialize_runtime(settings.provider_root, active, new_commit, plugins_root=root)
    assert (active / relative).read_bytes() == edited
    extra = upload(active, "components/uploaded/model/extra.py", b"extra\n")

    following = runtime_directory(root, next_commit)
    initialize_runtime(settings.provider_root, following, next_commit, plugins_root=root)
    assert (following / relative).read_bytes() == edited
    assert (following / "components/uploaded/model/extra.py").read_bytes() == extra.read_bytes()
    assert legacy_upload.read_bytes() == b"legacy bytes\n"
    assert (root / ".batteryland-active-runtime").read_text() == next_commit


def test_conflicting_upload_is_rejected_without_overwriting_either_runtime(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    old = runtime_directory(root, old_commit)
    initialize_runtime(settings.provider_root, old, old_commit, plugins_root=root)
    legacy_upload = upload(old, "components/uploaded/model/custom.py", b"legacy bytes\n")

    active = runtime_directory(root, new_commit)
    existing = upload(active, "components/uploaded/model/custom.py", b"newer bytes\n")
    with pytest.raises(DomainError) as conflict:
        initialize_runtime(settings.provider_root, active, new_commit, plugins_root=root)
    assert conflict.value.symbol == "conflict"
    assert existing.read_bytes() == b"newer bytes\n"
    assert legacy_upload.read_bytes() == b"legacy bytes\n"
    assert not (active / ".batteryland-runtime.json").exists()


def test_missing_previous_active_revision_requires_explicit_migration(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    next_commit = "3" * 40
    old = runtime_directory(root, old_commit)
    initialize_runtime(settings.provider_root, old, old_commit, plugins_root=root)
    upload(old, "components/uploaded/model/custom.py", b"legacy bytes\n")
    active = runtime_directory(root, new_commit)
    initialize_runtime(settings.provider_root, active, new_commit, plugins_root=root)

    shutil.rmtree(active)
    with pytest.raises(DomainError, match="migrate"):
        initialize_runtime(
            settings.provider_root,
            runtime_directory(root, next_commit),
            next_commit,
            plugins_root=root,
        )


def test_flat_pre_revision_runtime_is_named_and_rejected(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    initialize_runtime(settings.provider_root, root, old_commit)
    upload(root, "components/uploaded/model/custom.py", b"legacy bytes\n")

    with pytest.raises(DomainError) as error:
        initialize_runtime(
            settings.provider_root,
            runtime_directory(root, new_commit),
            new_commit,
            plugins_root=root,
        )
    assert error.value.symbol == "needs_reconciliation"
    assert "flat training runtime layout" in error.value.message
    assert str(root) in error.value.message


def test_symbolic_link_uploads_and_runtime_directories_are_rejected(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    old = runtime_directory(root, old_commit)
    initialize_runtime(settings.provider_root, old, old_commit, plugins_root=root)
    outside = tmp_path / "outside.py"
    outside.write_bytes(b"outside\n")
    link = old / "components/uploaded/model/linked.py"
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(outside)

    with pytest.raises(DomainError) as source_link:
        initialize_runtime(
            settings.provider_root,
            runtime_directory(root, new_commit),
            new_commit,
            plugins_root=root,
        )
    assert source_link.value.symbol == "needs_reconciliation"

    clean_root = tmp_path / "clean"
    clean_old = runtime_directory(clean_root, old_commit)
    initialize_runtime(settings.provider_root, clean_old, old_commit, plugins_root=clean_root)
    target = runtime_directory(clean_root, new_commit)
    target.mkdir(parents=True)
    escaped = tmp_path / "escaped"
    escaped.mkdir()
    (target / "components").symlink_to(escaped)
    with pytest.raises(DomainError) as destination_link:
        initialize_runtime(settings.provider_root, target, new_commit, plugins_root=clean_root)
    assert destination_link.value.symbol == "needs_reconciliation"
    assert not any(escaped.iterdir())


def test_fresh_runtime_preserves_local_edits_when_later_carrying_uploads(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    target = runtime_directory(root, new_commit)
    initialize_runtime(settings.provider_root, target, new_commit)
    base = target / "components/datafactory/BatteryLifeDataset.py"
    base.write_text("operator edited seed\n", encoding="utf-8")

    old = runtime_directory(root, old_commit)
    initialize_runtime(settings.provider_root, old, old_commit, plugins_root=root)
    upload(old, "components/uploaded/model/custom.py", b"legacy bytes\n")
    initialize_runtime(settings.provider_root, target, new_commit, plugins_root=root)

    assert (target / "components/uploaded/model/custom.py").read_bytes() == b"legacy bytes\n"
    assert base.read_text(encoding="utf-8") == "operator edited seed\n"


def test_runtime_manifest_records_carried_uploads(tmp_path, settings):
    root = tmp_path / "plugins"
    old_commit = "1" * 40
    new_commit = "2" * 40
    old = runtime_directory(root, old_commit)
    initialize_runtime(settings.provider_root, old, old_commit, plugins_root=root)
    upload(old, "components/uploaded/model/custom.py", b"legacy bytes\n")
    active = runtime_directory(root, new_commit)
    initialize_runtime(settings.provider_root, active, new_commit, plugins_root=root)

    manifest = json.loads((active / ".batteryland-runtime.json").read_text())
    entry = next(
        item
        for item in manifest["files"]
        if item["path"] == str(active / "components/uploaded/model/custom.py")
    )
    assert entry["status"] == "migrated"


def test_static_control_operations_scrub_ambient_federated_credentials(
    tmp_path, monkeypatch
) -> None:
    credentials = (
        "BATTERYLAND_FEDERATED_SERVER_URL",
        "BATTERYLAND_FEDERATED_OPERATOR_TOKEN",
        "BATTERYLAND_FEDERATED_JOIN_SECRET",
    )
    for name in credentials:
        monkeypatch.setenv(name, "ambient-sentinel")
    monkeypatch.setenv("PYTHONHOME", "/ambient-python-home")
    expected_runtime = {
        "executable": sys.executable,
        "prefix": sys.prefix,
        "python_version": sys.version.split()[0],
    }
    captured: dict[str, dict[str, str]] = {}

    def fake_run(command, **arguments):
        captured["env"] = arguments["env"]
        return subprocess.CompletedProcess(
            command,
            0,
            stdout=json.dumps({"ok": True, "runtime": expected_runtime, "data": []}),
        )

    monkeypatch.setattr(subprocess, "run", fake_run)
    channel = ControlChannel(
        Settings(data_dir=tmp_path),
        runtime_root=tmp_path / "runtime",
        bridge_path=tmp_path / "bridge.py",
        worker=cast(Any, object()),
        environment=lambda: {"EXPLICIT": "1"},
        ensure_runtime=lambda: None,
        identity=lambda: "unused",
    )

    assert channel.run(operations.INSPECT, {}, verify=False) == []
    child = captured["env"]
    assert set(credentials).isdisjoint(child)
    assert child["EXPLICIT"] == "1"
    assert "PYTHONHOME" not in child

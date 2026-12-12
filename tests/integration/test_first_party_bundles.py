"""First-party sync, capability slots and rollback levers."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from batteryland.bundles.manifest import load_manifest, manifest_sha256
from batteryland.bundles.registry import (
    ONNX_EXPORT_ID,
    ONNX_EXPORT_VERSION,
    SAMPLE_PAGE_ID,
    SAMPLE_PAGE_VERSION,
    FirstPartyRegistry,
)
from batteryland.bundles.service import BundleService
from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.db.database import Database
from batteryland.db.models import InstalledBundleRow
from batteryland.experiments.artifacts.export.service import create_model_export_service
from batteryland.storage.roots import StorageRoots
from tests.app_support import api_client, open_database

PACKAGED = Path(__file__).resolve().parents[2] / "src" / "batteryland" / "bundles" / "first_party"
ONNX_SLOTS = [
    {
        "slot": "experiment.detail.actions",
        "action": "export-onnx-fp32",
        "label": "导出 ONNX（FP32）",
        "kind": "download",
        "path": "/experiments/{experiment_id}/export?precision=fp32",
    },
    {
        "slot": "experiment.detail.actions",
        "action": "export-onnx-fp16",
        "label": "导出 ONNX（FP16）",
        "kind": "download",
        "path": "/experiments/{experiment_id}/export?precision=fp16",
    },
    {
        "slot": "experiment.detail.actions",
        "action": "export-onnx-int8",
        "label": "导出 ONNX（INT8）",
        "kind": "download",
        "path": "/experiments/{experiment_id}/export?precision=int8",
    },
]


def write_checksums(directory: Path) -> None:
    payload = {
        path.relative_to(directory).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(directory.rglob("*"))
        if path.is_file() and path.name != "checksums.json" and "__pycache__" not in path.parts
    }
    (directory / "checksums.json").write_text(
        json.dumps(payload, indent=2) + "\n", encoding="utf-8"
    )


def rewrite_manifest(directory: Path, mutate) -> None:
    path = directory / "manifest.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    mutate(payload)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_checksums(directory)


def copied_root(tmp_path: Path) -> Path:
    root = tmp_path / "first_party"
    shutil.copytree(PACKAGED, root)
    return root


def copy_version(root: Path, source: str, target: str) -> Path:
    directory = root / "onnx_export" / target
    shutil.copytree(root / "onnx_export" / source, directory)
    rewrite_manifest(directory, lambda value: value.update(version=target))
    return directory


def rows(database: Database) -> list[dict]:
    with database.unit_of_work() as unit:
        return unit.bundles.list()


def row(database: Database, identity: str, version: str) -> dict | None:
    with database.unit_of_work() as unit:
        return unit.bundles.get(identity, version)


@pytest.fixture
def database(tmp_path: Path):
    instance = open_database(tmp_path / "platform.sqlite")
    yield instance
    instance.engine.dispose()


def test_sync_is_idempotent_and_registers_the_pristine_defaults(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    registry = FirstPartyRegistry(database.unit_of_work, root)

    first = registry.sync()

    assert first == {"inserted": 2, "updated": 0, "unchanged": 0, "skipped": 0}
    onnx = row(database, ONNX_EXPORT_ID, ONNX_EXPORT_VERSION)
    sample = row(database, SAMPLE_PAGE_ID, SAMPLE_PAGE_VERSION)
    assert onnx is not None and onnx["source"] == "first_party"
    assert onnx["enabled"] is True and onnx["active"] is True
    assert onnx["status"] == "enabled"
    assert sample is not None and sample["source"] == "first_party"
    assert sample["enabled"] is False and sample["active"] is False
    assert sample["status"] == "disabled"
    snapshot = rows(database)

    second = registry.sync()

    assert second == {"inserted": 0, "updated": 0, "unchanged": 2, "skipped": 0}
    assert rows(database) == snapshot


def test_sync_refreshes_metadata_but_preserves_operator_flags(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    registry.enable(SAMPLE_PAGE_ID)
    registry.disable(ONNX_EXPORT_ID)
    before = row(database, SAMPLE_PAGE_ID, SAMPLE_PAGE_VERSION)
    assert before is not None

    def change(value: dict) -> None:
        value["description"] = "更新后的样例说明"
        value["permissions"]["storage_mb"] = 7

    rewrite_manifest(root / "sample_ui" / SAMPLE_PAGE_VERSION, change)
    result = registry.sync()

    after = row(database, SAMPLE_PAGE_ID, SAMPLE_PAGE_VERSION)
    assert result["updated"] == 1
    assert after is not None
    assert after["manifest_sha256"] != before["manifest_sha256"]
    assert after["permissions"]["storage_mb"] == 7
    assert after["enabled"] is True and after["active"] is True
    disabled = row(database, ONNX_EXPORT_ID, ONNX_EXPORT_VERSION)
    assert disabled is not None
    assert disabled["enabled"] is False and disabled["active"] is False


def test_catalog_advertises_onnx_slots_and_the_disabled_sample_appears_on_enable(
    settings: Settings,
) -> None:
    with api_client(settings) as client:
        ui = client.get("/api/v1/bundles/ui").json()["data"]["bundles"]
        by_id = {item["id"]: item for item in ui}
        assert SAMPLE_PAGE_ID not in by_id
        onnx = by_id[ONNX_EXPORT_ID]
        assert onnx["mode"] == "declarative"
        assert onnx["activation"] == "reload"
        assert onnx["pages"] == [] and onnx["nav"] == []
        assert onnx["slots"] == ONNX_SLOTS

        container = client.app.state.container
        container.bundle_registry.enable(SAMPLE_PAGE_ID)

        ui = client.get("/api/v1/bundles/ui").json()["data"]["bundles"]
        sample = next(item for item in ui if item["id"] == SAMPLE_PAGE_ID)
        assert sample["mode"] == "module"
        assert sample["activation"] == "hot"
        assert sample["slots"] == []
        assert sample["nav"] == [{"group": "系统", "path": "/bundle-samples/hot"}]
        page = sample["pages"][0]
        assert page["title"] == "热加载样例"
        assert page["url"] == (
            f"/api/v1/bundles/{SAMPLE_PAGE_ID}/assets/ui/page.js?version={SAMPLE_PAGE_VERSION}"
        )
        module = client.get(page["url"])
        assert module.status_code == 200
        assert (
            module.content
            == (PACKAGED / "sample_ui" / SAMPLE_PAGE_VERSION / "ui" / "page.js").read_bytes()
        )

        container.bundle_registry.disable(ONNX_EXPORT_ID)
        ui = client.get("/api/v1/bundles/ui").json()["data"]["bundles"]
        assert [item["id"] for item in ui] == [SAMPLE_PAGE_ID]


def test_activate_rolls_back_to_an_older_verified_version(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    copy_version(root, "1.0.0", "0.9.0")
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()

    newest = row(database, ONNX_EXPORT_ID, "1.0.0")
    older = row(database, ONNX_EXPORT_ID, "0.9.0")
    assert newest is not None and newest["active"] is True
    assert older is not None and older["enabled"] is True and older["active"] is False

    service = BundleService(
        database.unit_of_work, tmp_path / "var" / "bundles", trusted_ui_root=root
    )
    active = service.detail(ONNX_EXPORT_ID)
    assert active["version"] == "1.0.0"
    assert active["manifest"]["id"] == ONNX_EXPORT_ID

    registry.activate(ONNX_EXPORT_ID, "0.9.0")

    versions = {item["version"]: item for item in rows(database) if item["id"] == ONNX_EXPORT_ID}
    assert versions["0.9.0"]["active"] is True
    assert versions["1.0.0"]["active"] is False
    active = service.detail(ONNX_EXPORT_ID)
    assert active["version"] == "0.9.0"

    # Break the newer manifest without refreshing checksums: activation must
    # refuse and keep the older active row untouched.
    manifest = root / "onnx_export" / "1.0.0" / "manifest.json"
    manifest.write_text(manifest.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    with pytest.raises(DomainError) as failure:
        registry.activate(ONNX_EXPORT_ID, "1.0.0")
    assert failure.value.symbol == "invalid_input"
    assert "校验未通过" in failure.value.message
    versions = {item["version"]: item for item in rows(database) if item["id"] == ONNX_EXPORT_ID}
    assert versions["0.9.0"]["active"] is True
    assert versions["1.0.0"]["active"] is False


def test_new_shipped_version_does_not_resurrect_an_operator_disable(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    registry.disable(ONNX_EXPORT_ID)

    copy_version(root, "1.0.0", "2.0.0")
    result = registry.sync()

    assert result["inserted"] == 1
    versions = {item["version"]: item for item in rows(database) if item["id"] == ONNX_EXPORT_ID}
    assert set(versions) == {"1.0.0", "2.0.0"}
    for item in versions.values():
        assert item["enabled"] is False
        assert item["active"] is False


def test_removing_the_active_version_activates_the_newest_verified_one(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    copy_version(root, "1.0.0", "0.9.0")
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    newest = row(database, ONNX_EXPORT_ID, "1.0.0")
    assert newest is not None and newest["active"] is True

    shutil.rmtree(root / "onnx_export" / "1.0.0")
    registry.sync()

    versions = {item["version"]: item for item in rows(database) if item["id"] == ONNX_EXPORT_ID}
    assert versions["0.9.0"]["enabled"] is True
    assert versions["0.9.0"]["active"] is True
    assert versions["1.0.0"]["active"] is False


def test_an_operator_active_choice_survives_a_new_shipped_version(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    copy_version(root, "1.0.0", "0.9.0")
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    registry.activate(ONNX_EXPORT_ID, "0.9.0")

    copy_version(root, "0.9.0", "1.1.0")
    registry.sync()

    versions = {item["version"]: item for item in rows(database) if item["id"] == ONNX_EXPORT_ID}
    assert versions["1.1.0"]["enabled"] is True
    assert versions["1.1.0"]["active"] is False
    assert versions["0.9.0"]["active"] is True
    assert versions["1.0.0"]["active"] is False


def test_a_decoy_data_directory_does_not_shadow_the_packaged_tree(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    registry.enable(SAMPLE_PAGE_ID)

    decoy_root = tmp_path / "var" / "bundles"
    for identity, slug in (
        (ONNX_EXPORT_ID, "onnx_export"),
        (SAMPLE_PAGE_ID, "sample_ui"),
    ):
        shutil.copytree(root / slug / "1.0.0", decoy_root / identity / "1.0.0")

    service = BundleService(database.unit_of_work, decoy_root, trusted_ui_root=root)
    bundles = service.ui_contributions()["bundles"]
    onnx = next(item for item in bundles if item["id"] == ONNX_EXPORT_ID)
    assert onnx["slots"] == ONNX_SLOTS

    with database.unit_of_work() as unit:
        onnx_row = unit.bundles.get(ONNX_EXPORT_ID, ONNX_EXPORT_VERSION)
    assert onnx_row is not None
    registered = service._registered_directory(onnx_row)
    assert registered is not None
    assert registered.resolve() == (root / "onnx_export" / ONNX_EXPORT_VERSION).resolve()
    asset = service.ui_asset(SAMPLE_PAGE_ID, "ui/page.js", SAMPLE_PAGE_VERSION)
    assert asset is not None
    assert (
        asset.content == (root / "sample_ui" / SAMPLE_PAGE_VERSION / "ui" / "page.js").read_bytes()
    )


def run_cli(*arguments: str, data_dir: Path, first_party_root: Path | None = None, tmp_path: Path):
    environment = os.environ.copy()
    environment["BATTERYLAND_SOURCE_ROOTS"] = json.dumps({"demo": str(tmp_path / "source")})
    command = [
        sys.executable,
        "-m",
        "batteryland.main",
        "bundle",
        *arguments,
        "--data-dir",
        str(data_dir),
    ]
    if first_party_root is not None:
        command.extend(["--first-party-root", str(first_party_root)])
    return subprocess.run(command, capture_output=True, text=True, timeout=60, env=environment)


def test_cli_enable_disable_and_activate_are_rollback_levers(tmp_path: Path) -> None:
    (tmp_path / "source").mkdir()
    data_dir = tmp_path / "data"
    database = Database(data_dir / "platform.sqlite")
    database.initialize()
    try:
        disabled = run_cli("disable", ONNX_EXPORT_ID, data_dir=data_dir, tmp_path=tmp_path)
        assert disabled.returncode == 0, disabled.stderr
        assert "已停用" in disabled.stdout
        onnx = row(database, ONNX_EXPORT_ID, ONNX_EXPORT_VERSION)
        assert onnx is not None and onnx["enabled"] is False and onnx["active"] is False

        enabled = run_cli("enable", ONNX_EXPORT_ID, data_dir=data_dir, tmp_path=tmp_path)
        assert enabled.returncode == 0, enabled.stderr
        assert "已启用" in enabled.stdout
        onnx = row(database, ONNX_EXPORT_ID, ONNX_EXPORT_VERSION)
        assert onnx is not None and onnx["enabled"] is True and onnx["active"] is True

        sample = run_cli("enable", SAMPLE_PAGE_ID, data_dir=data_dir, tmp_path=tmp_path)
        assert sample.returncode == 0, sample.stderr
        sample_row = row(database, SAMPLE_PAGE_ID, SAMPLE_PAGE_VERSION)
        assert sample_row is not None and sample_row["active"] is True

        missing = run_cli("activate", ONNX_EXPORT_ID, "9.9.9", data_dir=data_dir, tmp_path=tmp_path)
        assert missing.returncode == 1
        assert "没有找到捆绑包" in missing.stderr
    finally:
        database.engine.dispose()


def test_cli_activate_accepts_an_injected_first_party_root(tmp_path: Path) -> None:
    (tmp_path / "source").mkdir()
    root = copied_root(tmp_path)
    copy_version(root, "1.0.0", "0.9.0")
    data_dir = tmp_path / "data"
    result = run_cli(
        "activate",
        ONNX_EXPORT_ID,
        "0.9.0",
        data_dir=data_dir,
        first_party_root=root,
        tmp_path=tmp_path,
    )

    assert result.returncode == 0, result.stderr
    assert "已激活" in result.stdout
    database = Database(data_dir / "platform.sqlite")
    database.initialize()
    try:
        versions = {
            item["version"]: item for item in rows(database) if item["id"] == ONNX_EXPORT_ID
        }
        assert versions["0.9.0"]["active"] is True
        assert versions["1.0.0"]["active"] is False
        assert versions["1.0.0"]["enabled"] is True
        settings = Settings(data_dir=data_dir, source_roots={})
        with pytest.raises(DomainError) as failure:
            create_model_export_service(
                settings,
                StorageRoots(data_dir),
                database.unit_of_work,
                object(),
                None,
                provider=object(),
            )
        assert failure.value.symbol == "provider_unavailable"
    finally:
        database.engine.dispose()


def test_cli_disable_succeeds_despite_a_foreign_active_conflict(tmp_path: Path) -> None:
    (tmp_path / "source").mkdir()
    data_dir = tmp_path / "data"
    database = Database(data_dir / "platform.sqlite")
    database.initialize()
    try:
        with database.unit_of_work() as unit:
            unit.session.add(
                InstalledBundleRow(
                    id=ONNX_EXPORT_ID,
                    version="9.9.9",
                    manifest_sha256="0" * 64,
                    source="directory",
                    source_ref=str(tmp_path / "outside"),
                    enabled=True,
                    active=True,
                    permissions={},
                    settings={},
                    host_api=">=1.0 <2.0",
                    status="enabled",
                )
            )
            unit.session.flush()
    finally:
        database.engine.dispose()

    result = run_cli("disable", ONNX_EXPORT_ID, data_dir=data_dir, tmp_path=tmp_path)

    assert result.returncode == 0, result.stderr
    assert "已停用" in result.stdout
    assert "warning:" in result.stderr
    assert "来自其他来源" in result.stderr
    database = Database(data_dir / "platform.sqlite")
    database.initialize()
    try:
        versions = [item for item in rows(database) if item["id"] == ONNX_EXPORT_ID]
        assert versions
        assert all(item["enabled"] is False and item["active"] is False for item in versions)
    finally:
        database.engine.dispose()


def bundle_logs(database: Database) -> list[dict]:
    with database.unit_of_work() as unit:
        result = unit.operation_logs.list(q=None, category="bundle", page=1, page_size=100)
    return result["items"]


def test_missing_or_empty_first_party_roots_are_no_ops(database: Database, tmp_path: Path) -> None:
    missing = FirstPartyRegistry(database.unit_of_work, tmp_path / "missing")
    assert missing.sync() == {"inserted": 0, "updated": 0, "unchanged": 0, "skipped": 0}
    assert rows(database) == []

    empty_root = tmp_path / "empty"
    empty_root.mkdir()
    empty = FirstPartyRegistry(database.unit_of_work, empty_root)
    assert empty.sync() == {"inserted": 0, "updated": 0, "unchanged": 0, "skipped": 0}
    assert rows(database) == []


def test_foreign_active_row_conflicts_without_any_update(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    with database.unit_of_work() as unit:
        installed = unit.session.query(InstalledBundleRow).filter(
            InstalledBundleRow.id == ONNX_EXPORT_ID
        )
        for row in installed:
            row.active = False
        unit.session.add(
            InstalledBundleRow(
                id=ONNX_EXPORT_ID,
                version="9.9.9",
                manifest_sha256="0" * 64,
                source="directory",
                source_ref=str(tmp_path / "outside"),
                enabled=True,
                active=True,
                permissions={},
                settings={},
                host_api=">=1.0 <2.0",
                status="enabled",
            )
        )
        unit.session.flush()
    snapshot = rows(database)

    with pytest.raises(DomainError) as sync_failure:
        registry.sync()
    assert sync_failure.value.symbol == "conflict"
    assert rows(database) == snapshot

    with pytest.raises(DomainError) as activate_failure:
        registry.activate(ONNX_EXPORT_ID, ONNX_EXPORT_VERSION)
    assert activate_failure.value.symbol == "conflict"
    assert rows(database) == snapshot


def test_activate_refreshes_metadata_and_clears_last_error(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    copy_version(root, "1.0.0", "0.9.0")
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    with database.unit_of_work() as unit:
        installed = unit.session.get(InstalledBundleRow, (ONNX_EXPORT_ID, "0.9.0"))
        assert installed is not None
        installed.manifest_sha256 = "0" * 64
        installed.permissions = {}
        installed.host_api = ">=0.0"
        installed.source_ref = "wrong"
        installed.last_error = "boom"
        unit.session.flush()

    registry.activate(ONNX_EXPORT_ID, "0.9.0")

    directory = root / "onnx_export" / "0.9.0"
    manifest = load_manifest(directory)
    updated = row(database, ONNX_EXPORT_ID, "0.9.0")
    assert updated is not None
    assert updated["active"] is True
    assert updated["manifest_sha256"] == manifest_sha256(directory)
    assert updated["permissions"] == manifest.permissions.model_dump(mode="json")
    assert updated["host_api"] == manifest.host.api
    assert updated["source_ref"] == "onnx_export/0.9.0"
    assert updated["last_error"] is None


def test_present_but_invalid_active_version_is_preserved(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    copy_version(root, "1.0.0", "0.9.0")
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    manifest = root / "onnx_export" / "1.0.0" / "manifest.json"
    manifest.write_text(manifest.read_text(encoding="utf-8") + "\n", encoding="utf-8")

    registry.sync()

    versions = {item["version"]: item for item in rows(database) if item["id"] == ONNX_EXPORT_ID}
    assert versions["1.0.0"]["active"] is True
    assert versions["1.0.0"]["enabled"] is True
    assert versions["0.9.0"]["active"] is False


def test_removing_the_active_version_activates_the_newest_enabled_version(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    copy_version(root, "1.0.0", "0.9.0")
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    copy_version(root, "1.0.0", "0.8.0")
    shutil.rmtree(root / "onnx_export" / "1.0.0")

    registry.sync()

    versions = {item["version"]: item for item in rows(database) if item["id"] == ONNX_EXPORT_ID}
    assert versions["0.9.0"]["enabled"] is True
    assert versions["0.9.0"]["active"] is True
    assert versions["0.8.0"]["enabled"] is True
    assert versions["0.8.0"]["active"] is False


def _remove_checksums(directory: Path) -> None:
    path = directory / "manifest.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload.pop("checksums")
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (directory / "checksums.json").unlink()


def _corrupt_checksum(directory: Path) -> None:
    (directory / "backend/service.py").write_text("# changed\n", encoding="utf-8")


@pytest.mark.parametrize(
    "mutate",
    [_remove_checksums, _corrupt_checksum],
    ids=["missing-checksums", "failing-verification"],
)
def test_sync_does_not_auto_activate_an_unloadable_host_version(
    database: Database, tmp_path: Path, mutate
) -> None:
    root = copied_root(tmp_path)
    copy_version(root, "1.0.0", "0.9.0")
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    mutate(root / "onnx_export" / "0.9.0")
    shutil.rmtree(root / "onnx_export" / "1.0.0")

    registry.sync()

    versions = {item["version"]: item for item in rows(database) if item["id"] == ONNX_EXPORT_ID}
    assert versions["0.9.0"]["enabled"] is True
    assert versions["0.9.0"]["active"] is False


def test_activate_refuses_a_foreign_inactive_row(database: Database, tmp_path: Path) -> None:
    root = copied_root(tmp_path)
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    with database.unit_of_work() as unit:
        for current in unit.session.query(InstalledBundleRow).filter(
            InstalledBundleRow.id == ONNX_EXPORT_ID
        ):
            current.active = False
        unit.session.add(
            InstalledBundleRow(
                id=ONNX_EXPORT_ID,
                version="9.9.9",
                manifest_sha256="0" * 64,
                source="directory",
                source_ref=str(tmp_path / "outside"),
                enabled=True,
                active=False,
                permissions={},
                settings={},
                host_api=">=1.0 <2.0",
                status="enabled",
            )
        )
        unit.session.flush()
    snapshot = rows(database)

    with pytest.raises(DomainError) as failure:
        registry.activate(ONNX_EXPORT_ID, "9.9.9")

    assert failure.value.symbol == "conflict"
    assert rows(database) == snapshot
    assert bundle_logs(database) == []


def test_activate_does_not_log_when_the_target_update_matches_no_rows(
    database: Database, tmp_path: Path, monkeypatch
) -> None:
    root = copied_root(tmp_path)
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    directory = root / "onnx_export" / "1.0.0"
    manifest = load_manifest(directory)
    target = row(database, ONNX_EXPORT_ID, ONNX_EXPORT_VERSION)
    assert target is not None

    class Result:
        rowcount = 0

    class Session:
        def execute(self, statement):
            return Result()

    class Bundles:
        def versions(self, identity):
            return [target]

    class Unit:
        session = Session()
        bundles = Bundles()

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    monkeypatch.setattr(registry, "units", lambda: Unit())
    monkeypatch.setattr(FirstPartyRegistry, "directory", lambda self, i, v: directory)
    monkeypatch.setattr(FirstPartyRegistry, "_verify", lambda self, i, v, d: manifest)

    with pytest.raises(DomainError) as failure:
        registry.activate(ONNX_EXPORT_ID, ONNX_EXPORT_VERSION)

    assert failure.value.symbol == "not_found"
    assert bundle_logs(database) == []


def test_failed_bundle_commands_write_no_log_row(database: Database, tmp_path: Path) -> None:
    root = copied_root(tmp_path)
    copy_version(root, "1.0.0", "0.9.0")
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    _remove_checksums(root / "onnx_export" / "1.0.0")

    with pytest.raises(DomainError):
        registry.enable(ONNX_EXPORT_ID)
    assert bundle_logs(database) == []

    with pytest.raises(DomainError):
        registry.disable("batteryland.missing")
    assert bundle_logs(database) == []

    with pytest.raises(DomainError):
        registry.activate(ONNX_EXPORT_ID, ONNX_EXPORT_VERSION)
    assert bundle_logs(database) == []


def test_host_runtime_bundle_without_checksums_cannot_be_activated(
    database: Database, tmp_path: Path
) -> None:
    root = copied_root(tmp_path)
    copy_version(root, "1.0.0", "0.9.0")
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    directory = root / "onnx_export" / "1.0.0"
    path = directory / "manifest.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload.pop("checksums")
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (directory / "checksums.json").unlink()

    with pytest.raises(DomainError) as failure:
        registry.activate(ONNX_EXPORT_ID, "1.0.0")

    assert failure.value.symbol == "invalid_input"
    assert "校验清单" in failure.value.message
    versions = {item["version"]: item for item in rows(database) if item["id"] == ONNX_EXPORT_ID}
    assert versions["1.0.0"]["active"] is True
    assert versions["1.0.0"]["enabled"] is True


def test_bundle_commands_write_exactly_one_log_row(database: Database, tmp_path: Path) -> None:
    root = copied_root(tmp_path)
    copy_version(root, "1.0.0", "0.9.0")
    registry = FirstPartyRegistry(database.unit_of_work, root)
    registry.sync()
    assert bundle_logs(database) == []

    registry.disable(ONNX_EXPORT_ID)
    logs = bundle_logs(database)
    assert len(logs) == 1
    assert logs[0]["action"] == "停用捆绑包"
    assert logs[0]["actor"] is None

    registry.enable(ONNX_EXPORT_ID)
    logs = bundle_logs(database)
    assert len(logs) == 2
    assert logs[0]["action"] == "启用捆绑包"
    assert logs[0]["actor"] is None

    registry.activate(ONNX_EXPORT_ID, "0.9.0")
    logs = bundle_logs(database)
    assert len(logs) == 3
    assert logs[0]["action"] == "激活捆绑包"

    manifest = root / "onnx_export" / "1.0.0" / "manifest.json"
    manifest.write_text(manifest.read_text(encoding="utf-8") + "\n", encoding="utf-8")
    with pytest.raises(DomainError):
        registry.activate(ONNX_EXPORT_ID, "1.0.0")
    assert len(bundle_logs(database)) == 3
    assert {item["category"] for item in bundle_logs(database)} == {"bundle"}

"""The backend actually runs the active first-party host bundle, or fails closed."""

from __future__ import annotations

import hashlib
import json
import shutil
from collections.abc import Callable
from pathlib import Path
from uuid import uuid4

import pytest

import batteryland.bundles.loader as loader
import batteryland.experiments.artifacts.export.service as export_service
from batteryland.bundles.manifest import manifest_sha256
from batteryland.bundles.registry import ONNX_EXPORT_ID, FirstPartyRegistry
from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.db.models import InstalledBundleRow
from batteryland.experiments.artifacts.export.service import create_model_export_service
from batteryland.storage.roots import StorageRoots
from tests.app_support import api_client, open_database
from tests.support import load_packaged_export_service

PACKAGED = Path(__file__).resolve().parents[2] / "src" / "batteryland" / "bundles" / "first_party"
PACKAGED_ONNX = PACKAGED / "onnx_export" / "1.0.0"
UNAVAILABLE = "模型导出捆绑包未启用或不可用"
NO_SYNC = {"inserted": 0, "updated": 0, "unchanged": 0, "skipped": 0}


def write_checksums(directory: Path) -> None:
    payload = {
        path.relative_to(directory).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(directory.rglob("*"))
        if path.is_file() and path.name != "checksums.json" and "__pycache__" not in path.parts
    }
    (directory / "checksums.json").write_text(
        json.dumps(payload, indent=2) + "\n", encoding="utf-8"
    )


def rewrite_manifest(directory: Path, mutate: Callable[[dict], None]) -> None:
    path = directory / "manifest.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    mutate(payload)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_checksums(directory)


def copy_bundle(root: Path, version: str = "1.0.0") -> Path:
    target = root / "onnx_export" / version
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(
        PACKAGED_ONNX,
        target,
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
    )
    if version != "1.0.0":
        rewrite_manifest(target, lambda value: value.update(version=version))
    return target


def copy_root(tmp_path: Path, versions: tuple[str, ...] = ("1.0.0",)) -> Path:
    root = tmp_path / "first_party"
    for version in versions:
        copy_bundle(root, version)
    return root


def load_version_service(root: Path, version: str):
    return loader.load_module(
        root / "onnx_export" / version / "backend" / "service.py",
        root=root,
    )


def seed_active_row(
    settings: Settings,
    directory: Path,
    *,
    source_ref: str | None = None,
    digest: str | None = None,
    source: str = "first_party",
    enabled: bool = True,
) -> None:
    database = open_database(settings.data_dir / "platform.sqlite")
    try:
        with database.unit_of_work() as unit:
            unit.session.add(
                InstalledBundleRow(
                    id=ONNX_EXPORT_ID,
                    version="1.0.0",
                    manifest_sha256=digest or manifest_sha256(directory),
                    source=source,
                    source_ref=source_ref or "onnx_export/1.0.0",
                    enabled=enabled,
                    active=True,
                    permissions={},
                    settings={},
                    host_api=">=1.0 <2.0",
                    status="enabled" if enabled else "disabled",
                )
            )
            unit.session.flush()
    finally:
        database.engine.dispose()


def assert_export_unavailable(client) -> None:
    response = client.get(f"/api/v1/experiments/{uuid4()}/export?precision=fp32")
    assert response.status_code == 503, response.text
    body = response.json()
    assert body["code"] == 1007
    assert body["message"] == UNAVAILABLE
    assert body["data"]["error"] == "provider_unavailable"
    assert client.get("/api/v1/bundles").status_code == 200


@pytest.fixture
def loader_calls(monkeypatch) -> list[Path]:
    original = loader.load_module
    calls: list[Path] = []

    def spy(path, name=None, *, root=None):
        calls.append(Path(path))
        return original(path, name, root=root)

    monkeypatch.setattr(loader, "load_module", spy)
    return calls


def test_default_startup_loads_the_packaged_version(settings: Settings) -> None:
    packaged = load_packaged_export_service()

    with api_client(settings) as client:
        service = client.app.state.container.model_exports
        assert type(service) is packaged.ModelExportService


def test_injected_root_active_old_version_is_the_one_loaded(
    settings: Settings, tmp_path: Path, monkeypatch, loader_calls: list[Path]
) -> None:
    root = copy_root(tmp_path, ("0.9.0", "1.0.0"))
    older = load_version_service(root, "0.9.0")
    database = open_database(settings.data_dir / "platform.sqlite")
    try:
        registry = FirstPartyRegistry(database.unit_of_work, root)
        registry.sync()
        registry.activate(ONNX_EXPORT_ID, "0.9.0")
    finally:
        database.engine.dispose()

    with api_client(settings, first_party_root=root) as client:
        service = client.app.state.container.model_exports
        assert type(service) is older.ModelExportService

    assert loader_calls
    assert all("1.0.0" not in path.as_posix() for path in loader_calls)


def test_missing_active_row_starts_with_a_fail_closed_stub(
    settings: Settings, tmp_path: Path
) -> None:
    root = tmp_path / "first_party"
    root.mkdir()

    with api_client(settings, first_party_root=root) as client:
        assert_export_unavailable(client)


def test_disabled_row_starts_with_a_fail_closed_stub(settings: Settings, tmp_path: Path) -> None:
    root = copy_root(tmp_path)
    database = open_database(settings.data_dir / "platform.sqlite")
    try:
        registry = FirstPartyRegistry(database.unit_of_work, root)
        registry.sync()
        registry.disable(ONNX_EXPORT_ID)
    finally:
        database.engine.dispose()

    with api_client(settings, first_party_root=root) as client:
        assert_export_unavailable(client)


def test_active_but_disabled_row_fails_closed(
    settings: Settings, tmp_path: Path, monkeypatch, loader_calls: list[Path]
) -> None:
    root = copy_root(tmp_path)
    seed_active_row(settings, root / "onnx_export" / "1.0.0", enabled=False)
    monkeypatch.setattr(FirstPartyRegistry, "sync", lambda self: dict(NO_SYNC))

    with api_client(settings, first_party_root=root) as client:
        assert_export_unavailable(client)

    assert loader_calls == []


def test_foreign_active_row_is_rejected_by_the_resolver(
    settings: Settings, tmp_path: Path, monkeypatch, loader_calls: list[Path]
) -> None:
    root = copy_root(tmp_path)
    seed_active_row(settings, root / "onnx_export" / "1.0.0", source="directory")
    monkeypatch.setattr(FirstPartyRegistry, "sync", lambda self: dict(NO_SYNC))

    with api_client(settings, first_party_root=root) as client:
        assert_export_unavailable(client)

    assert loader_calls == []


def test_startup_survives_a_registry_sync_failure(settings: Settings, monkeypatch) -> None:
    def fail(self):
        raise RuntimeError("sync exploded")

    monkeypatch.setattr(FirstPartyRegistry, "sync", fail)

    with api_client(settings) as client:
        assert_export_unavailable(client)


def _checksum_failure(directory: Path) -> dict | None:
    (directory / "backend/service.py").write_text("# changed\n", encoding="utf-8")
    return None


def _manifest_digest_failure(directory: Path) -> dict | None:
    return {"manifest_sha256": "0" * 64}


def _identity_failure(directory: Path) -> dict | None:
    rewrite_manifest(directory, lambda value: value.update(id="batteryland.other"))
    return None


def _missing_checksums_failure(directory: Path) -> dict | None:
    path = directory / "manifest.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    payload.pop("checksums")
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (directory / "checksums.json").unlink()
    return None


def _non_host_runtime_failure(directory: Path) -> dict | None:
    def mutate(value: dict) -> None:
        value["backend"]["runtime"] = "bundle-env"
        value["activation"] = "hot"

    rewrite_manifest(directory, mutate)
    return None


def _duplicate_version_failure(directory: Path) -> dict | None:
    duplicate = directory.parent.parent / "onnx_export_duplicate" / "1.0.0"
    duplicate.parent.mkdir(parents=True)
    shutil.copytree(directory, duplicate)
    return None


def _symlink_failure(directory: Path) -> dict | None:
    outside = directory.parent.parent.parent / "outside-service.py"
    outside.write_text("VALUE = 1\n", encoding="utf-8")
    service = directory / "backend/service.py"
    service.unlink()
    service.symlink_to(outside)
    return None


@pytest.mark.parametrize(
    "mutate",
    [
        _checksum_failure,
        _manifest_digest_failure,
        _identity_failure,
        _missing_checksums_failure,
        _non_host_runtime_failure,
        _duplicate_version_failure,
        _symlink_failure,
    ],
    ids=[
        "checksum",
        "manifest-digest",
        "identity",
        "missing-checksums",
        "non-host-runtime",
        "duplicate-version",
        "symlink",
    ],
)
def test_verification_failures_fail_closed_without_loading(
    settings: Settings,
    tmp_path: Path,
    monkeypatch,
    loader_calls: list[Path],
    mutate: Callable[[Path], dict | None],
) -> None:
    root = copy_root(tmp_path)
    directory = root / "onnx_export" / "1.0.0"
    overrides = mutate(directory)
    seed_active_row(
        settings,
        directory,
        digest=overrides.get("manifest_sha256") if overrides else None,
    )
    monkeypatch.setattr(FirstPartyRegistry, "sync", lambda self: dict(NO_SYNC))

    with api_client(settings, first_party_root=root) as client:
        assert_export_unavailable(client)

    assert loader_calls == []


def test_a_source_ref_escape_cannot_select_bundle_code(
    settings: Settings, tmp_path: Path, monkeypatch, loader_calls: list[Path]
) -> None:
    external_root = tmp_path / "external"
    external = copy_bundle(external_root)
    root = tmp_path / "first_party"
    root.mkdir()
    seed_active_row(settings, external, source_ref=str(external))
    monkeypatch.setattr(FirstPartyRegistry, "sync", lambda self: dict(NO_SYNC))

    with api_client(settings, first_party_root=root) as client:
        assert_export_unavailable(client)

    assert loader_calls == []


def test_entry_raising_after_verification_does_not_stop_startup(
    settings: Settings, tmp_path: Path, monkeypatch, loader_calls: list[Path]
) -> None:
    root = copy_root(tmp_path)
    directory = root / "onnx_export" / "1.0.0"
    (directory / "backend/entry.py").write_text(
        "def create_service(ports):\n    raise RuntimeError('boom')\n",
        encoding="utf-8",
    )
    write_checksums(directory)
    seed_active_row(settings, directory)
    monkeypatch.setattr(FirstPartyRegistry, "sync", lambda self: dict(NO_SYNC))

    with api_client(settings, first_party_root=root) as client:
        assert_export_unavailable(client)

    assert any(path.name == "entry.py" for path in loader_calls)


def test_rollback_survives_a_restart(settings: Settings, tmp_path: Path) -> None:
    root = copy_root(tmp_path, ("0.9.0", "1.0.0"))
    newer = load_version_service(root, "1.0.0")
    older = load_version_service(root, "0.9.0")

    with api_client(settings, first_party_root=root) as first:
        assert type(first.app.state.container.model_exports) is newer.ModelExportService
        first.app.state.container.bundle_registry.activate(ONNX_EXPORT_ID, "0.9.0")

    with api_client(settings, first_party_root=root) as second:
        assert type(second.app.state.container.model_exports) is older.ModelExportService


def test_close_tolerates_an_unset_compose_attribute() -> None:
    from batteryland.container import Container

    container = object.__new__(Container)
    container.close()


def test_require_callable_rejects_an_entry_missing_one_port_method() -> None:
    class Partial:
        def export(self, experiment_id: str, precision: str = "fp32"):
            return Path("x"), "x"

        def lease(self, path: Path) -> None:
            return None

        def release(self, path: Path) -> None:
            return None

    with pytest.raises(DomainError) as failure:
        export_service._require_callable(Partial())

    assert failure.value.symbol == "provider_unavailable"


def test_injected_root_rows_are_not_loaded_by_the_default_resolver(
    settings: Settings, tmp_path: Path, loader_calls: list[Path]
) -> None:
    # These are the rows a --first-party-root CLI action creates.
    root = copy_root(tmp_path, ("0.9.0", "1.0.0"))
    database = open_database(settings.data_dir / "platform.sqlite")
    try:
        registry = FirstPartyRegistry(database.unit_of_work, root)
        registry.sync()
        registry.activate(ONNX_EXPORT_ID, "0.9.0")

        with pytest.raises(DomainError) as failure:
            create_model_export_service(
                settings,
                StorageRoots(settings.data_dir),
                database.unit_of_work,
                object(),
                None,
                provider=object(),
            )
    finally:
        database.engine.dispose()

    assert failure.value.symbol == "provider_unavailable"
    assert loader_calls == []

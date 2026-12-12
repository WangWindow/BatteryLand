import hashlib
import json
import shutil
import sys
from collections.abc import Callable
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from batteryland.bundles.manifest import manifest_sha256
from batteryland.bundles.service import BundleService
from batteryland.bundles.verify import verify_bundle
from batteryland.config import Settings
from batteryland.db.models import InstalledBundleRow
from tests.app_support import api_client

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "bundles" / "sample-ui"
IDENTITY = "batteryland.sample-ui"
VERSION = "1.0.0"
PAGE_URL = f"/api/v1/bundles/{IDENTITY}/assets/ui/page.js?version={VERSION}"
STYLE_URL = f"/api/v1/bundles/{IDENTITY}/assets/ui/page.css?version={VERSION}"


def install(root: Path, identity: str = IDENTITY, version: str = VERSION) -> Path:
    target = root / identity / version
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(FIXTURE, target)
    return target


def write_checksums(root: Path) -> None:
    payload = {
        path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(root.rglob("*"))
        if path.is_file() and path.name != "checksums.json" and "__pycache__" not in path.parts
    }
    (root / "checksums.json").write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def rewrite_manifest(root: Path, mutate: Callable[[dict], None]) -> None:
    path = root / "manifest.json"
    payload = json.loads(path.read_text(encoding="utf-8"))
    mutate(payload)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_checksums(root)


def register(
    client: TestClient,
    directory: Path,
    *,
    identity: str = IDENTITY,
    version: str = VERSION,
    active: bool = True,
    enabled: bool = True,
    digest: str | None = None,
) -> None:
    with client.app.state.container.database.unit_of_work() as unit:
        unit.session.add(
            InstalledBundleRow(
                id=identity,
                version=version,
                manifest_sha256=digest if digest is not None else manifest_sha256(directory),
                source="directory",
                source_ref=str(directory),
                enabled=enabled,
                active=active,
                permissions={"ui_slots": []},
                settings={},
                host_api=">=1.0 <2.0",
                status="enabled" if enabled else "disabled",
            )
        )


def inject_trusted_root(client: TestClient, root: Path) -> None:
    container = client.app.state.container
    container.bundles = BundleService(
        container.database.unit_of_work,
        container.roots.bundles,
        trusted_ui_root=root,
    )


def ui_bundles(client: TestClient) -> list[dict]:
    response = client.get("/api/v1/bundles/ui")
    assert response.status_code == 200
    return response.json()["data"]["bundles"]


def test_ui_contribution_shape_and_declared_assets(settings: Settings, tmp_path: Path) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory)

        response = client.get("/api/v1/bundles/ui")

        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
        assert response.json() == {
            "code": 0,
            "message": "ok",
            "data": {
                "bundles": [
                    {
                        "id": IDENTITY,
                        "version": VERSION,
                        "mode": "module",
                        "activation": "hot",
                        "pages": [
                            {
                                "path": "/bundle-samples/hot",
                                "title": "热加载样例",
                                "icon": "Puzzle",
                                "url": PAGE_URL,
                                "styles": [STYLE_URL],
                            }
                        ],
                        "nav": [{"group": "系统", "path": "/bundle-samples/hot"}],
                        "slots": [],
                    }
                ]
            },
        }

        page = response.json()["data"]["bundles"][0]["pages"][0]
        module = client.get(page["url"])
        assert module.status_code == 200
        assert module.headers["content-type"].startswith("text/javascript")
        assert module.headers["cache-control"] == "no-cache"
        assert module.headers["x-content-type-options"] == "nosniff"
        assert module.content == (directory / "ui/page.js").read_bytes()

        style = client.get(page["styles"][0])
        assert style.status_code == 200
        assert style.headers["content-type"].startswith("text/css")
        assert style.headers["cache-control"] == "no-cache"
        assert style.headers["x-content-type-options"] == "nosniff"
        assert style.content == (directory / "ui/page.css").read_bytes()

        # The capability route must not be swallowed by /{bundle_id}.
        detail = client.get(f"/api/v1/bundles/{IDENTITY}")
        assert detail.status_code == 200
        assert detail.json()["data"]["manifest"]["ui"]["mode"] == "module"


@pytest.mark.parametrize(("active", "enabled"), [(True, False), (False, True)])
def test_disabled_or_inactive_rows_contribute_nothing(
    settings: Settings, tmp_path: Path, active: bool, enabled: bool
) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory, active=active, enabled=enabled)

        assert ui_bundles(client) == []
        assert client.get(PAGE_URL).status_code == 404


def test_unregistered_on_disk_bundle_contributes_nothing(
    settings: Settings, tmp_path: Path
) -> None:
    trusted = tmp_path / "first_party"
    install(trusted)
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)

        assert ui_bundles(client) == []
        assert client.get(PAGE_URL).status_code == 404


def test_var_bundles_is_not_trusted_without_an_explicit_first_party_root(
    settings: Settings,
) -> None:
    directory = install(settings.data_dir / "bundles")
    with api_client(settings) as client:
        # The container default is the packaged first-party root, not var/bundles.
        register(client, directory)

        # The packaged ONNX bundle is registered by startup sync, but the
        # side-loaded sample under var/bundles must not be trusted.
        assert [item["id"] for item in ui_bundles(client) if item["id"] == IDENTITY] == []
        assert client.get(PAGE_URL).status_code == 404


def test_external_source_is_excluded_even_when_verification_passes(
    settings: Settings, tmp_path: Path
) -> None:
    external = tmp_path / "external"
    directory = install(external)
    with api_client(settings) as client:
        inject_trusted_root(client, tmp_path / "first_party")
        register(client, directory)

        assert ui_bundles(client) == []
        assert client.get(PAGE_URL).status_code == 404


def test_declarative_bundles_are_not_advertised(settings: Settings, tmp_path: Path) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)

    def mutate(value: dict) -> None:
        value["host"]["ui"] = "declarative-1"
        value["ui"]["mode"] = "declarative"
        value["ui"]["pages"][0].pop("file")

    rewrite_manifest(directory, mutate)
    assert verify_bundle(directory).ok is True
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory)

        assert ui_bundles(client) == []
        assert client.get(PAGE_URL).status_code == 404


def test_bundles_with_backend_code_are_not_advertised(settings: Settings, tmp_path: Path) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    (directory / "backend").mkdir()
    (directory / "backend/entry.py").write_text(
        "raise RuntimeError('must never be imported')\n", encoding="utf-8"
    )

    def mutate(value: dict) -> None:
        value["backend"] = {
            "runtime": "bundle-env",
            "entry": "backend/entry.py:register",
            "requirements": [],
            "routes": [],
            "jobs": [],
            "analysis_kinds": [],
        }

    rewrite_manifest(directory, mutate)
    assert verify_bundle(directory).ok is True
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory)

        assert ui_bundles(client) == []
        assert client.get(PAGE_URL).status_code == 404


def test_manifest_digest_must_match_when_recorded(settings: Settings, tmp_path: Path) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory, digest="0" * 64)

        assert ui_bundles(client) == []
        assert client.get(PAGE_URL).status_code == 404


def test_blank_manifest_digest_is_not_enough(settings: Settings, tmp_path: Path) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory, digest="")

        assert ui_bundles(client) == []
        assert client.get(PAGE_URL).status_code == 404


def test_missing_checksum_manifest_is_not_enough_for_module_assets(
    settings: Settings, tmp_path: Path
) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    rewrite_manifest(directory, lambda value: value.pop("checksums"))
    (directory / "checksums.json").unlink()
    # Stage 0 verification only warns without a checksum list; the executable
    # UI capability must still fail closed.
    assert verify_bundle(directory).ok is True
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory)

        assert ui_bundles(client) == []
        assert client.get(PAGE_URL).status_code == 404


@pytest.mark.parametrize(
    "mutate",
    [
        lambda value: value.update(id="batteryland.other"),
        lambda value: value.update(version="9.9.9"),
    ],
    ids=["identity-mismatch", "version-mismatch"],
)
def test_manifest_identity_must_match_the_registered_row(
    settings: Settings, tmp_path: Path, mutate: Callable[[dict], None]
) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    rewrite_manifest(directory, mutate)
    assert verify_bundle(directory).ok is True
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory)

        assert ui_bundles(client) == []
        assert client.get(PAGE_URL).status_code == 404


def test_broken_checksum_and_missing_referenced_file_are_excluded(
    settings: Settings, tmp_path: Path
) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory)
        (directory / "ui/page.js").write_text("changed\n", encoding="utf-8")
        (directory / "ui/page.css").unlink()

        assert ui_bundles(client) == []
        assert client.get(PAGE_URL).status_code == 404


def test_asset_route_serves_only_declared_trusted_files(settings: Settings, tmp_path: Path) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory)

        base = f"/api/v1/bundles/{IDENTITY}/assets"
        assert client.get(f"{base}/manifest.json", params={"version": VERSION}).status_code == 404
        assert client.get(f"{base}/checksums.json", params={"version": VERSION}).status_code == 404
        assert client.get(f"{base}/ui/other.js", params={"version": VERSION}).status_code == 404
        assert client.get(PAGE_URL).status_code == 200
        # No version still resolves the single active row.
        assert client.get(f"{base}/ui/page.js").status_code == 200
        # A version query must identify the row that owns the file.
        assert client.get(f"{base}/ui/page.js", params={"version": "2.0.0"}).status_code == 404


def test_an_existing_undeclared_file_is_not_served(settings: Settings, tmp_path: Path) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    (directory / "ui/undeclared.js").write_text("throw new Error('undeclared')\n", encoding="utf-8")
    # Keep verification green: the checksum list covers the extra file, but the
    # manifest does not declare it as a page module or style.
    rewrite_manifest(directory, lambda value: None)
    assert verify_bundle(directory).ok is True
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory)

        assert len(ui_bundles(client)) == 1
        base = f"/api/v1/bundles/{IDENTITY}/assets"
        assert (
            client.get(f"{base}/ui/undeclared.js", params={"version": VERSION}).status_code == 404
        )
        assert client.get(PAGE_URL).status_code == 200


def test_path_traversal_is_not_found(settings: Settings, tmp_path: Path) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory)

        base = f"/api/v1/bundles/{IDENTITY}/assets"
        for path in ("%2e%2e/manifest.json", "..%2fmanifest.json", "%2e%2e%2fmanifest.json"):
            response = client.get(f"{base}/{path}", params={"version": VERSION})
            assert response.status_code == 404, path
        assert client.get(PAGE_URL).status_code == 200


def test_declared_symlink_escape_disables_the_bundle(settings: Settings, tmp_path: Path) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    outside = tmp_path / "outside.css"
    outside.write_text(".leak { color: red; }\n", encoding="utf-8")
    (directory / "ui/leak.css").symlink_to(outside)
    rewrite_manifest(
        directory,
        lambda value: value["ui"]["assets"].append("ui/leak.css"),
    )
    assert verify_bundle(directory).ok is False
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory)

        assert ui_bundles(client) == []
        assert (
            client.get(
                f"/api/v1/bundles/{IDENTITY}/assets/ui/leak.css", params={"version": VERSION}
            ).status_code
            == 404
        )
        assert client.get(PAGE_URL).status_code == 404


def test_serving_the_module_is_verbatim_and_does_not_import_bundle_code(
    settings: Settings, tmp_path: Path
) -> None:
    trusted = tmp_path / "first_party"
    directory = install(trusted)
    source = (directory / "ui/page.js").read_bytes()
    with api_client(settings) as client:
        inject_trusted_root(client, trusted)
        register(client, directory)

        response = client.get(PAGE_URL)

        assert response.content == source
        assert b"export default function mount(root)" in response.content
        assert "batteryland.sample_ui" not in sys.modules
        assert not list(directory.rglob("__pycache__"))

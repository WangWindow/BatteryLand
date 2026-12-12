import shutil
from pathlib import Path

from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.config import Settings
from batteryland.db.models import InstalledBundleRow
from tests.app_support import api_client

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "bundles" / "hello"


def install(directory: Path) -> None:
    target = directory / "bundles" / "batteryland.hello" / "1.0.0"
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copytree(FIXTURE, target)


def register(client: TestClient, *, active: bool = True, status: str = "enabled") -> None:
    with client.app.state.container.database.unit_of_work() as unit:
        unit.session.add(
            InstalledBundleRow(
                id="batteryland.hello",
                version="1.0.0",
                manifest_sha256="a" * 64,
                source="directory",
                source_ref=None,
                enabled=True,
                active=active,
                permissions={},
                settings={},
                host_api=">=1.0 <2.0",
                status=status,
            )
        )


def test_bundles_api_lists_and_opens_an_on_disk_bundle(settings: Settings) -> None:
    install(settings.data_dir)
    with api_client(settings) as client:
        # Startup sync also registers the packaged first-party bundles; filter
        # the on-disk fixture by its unique name.
        listing = client.get("/api/v1/bundles", params={"q": "hello"})
        assert listing.status_code == 200
        body = listing.json()
        assert body["code"] == 0
        assert body["data"]["total"] == 1
        item = body["data"]["items"][0]
        assert set(item) == {
            "id",
            "name",
            "version",
            "kind",
            "origin",
            "status",
            "verification",
        }
        assert item["id"] == "batteryland.hello"
        assert item["origin"] == "on_disk"
        assert item["status"] == "unregistered"
        assert item["verification"] == {"ok": True, "findings": []}

        detail = client.get("/api/v1/bundles/batteryland.hello")
        assert detail.status_code == 200
        data = detail.json()["data"]
        assert data["manifest"]["id"] == "batteryland.hello"
        assert data["manifest"]["schema"] == 1
        assert data["versions"] == ["1.0.0"]

        filtered = client.get("/api/v1/bundles", params={"q": "hello"})
        assert filtered.json()["data"]["total"] == 1
        missing = client.get("/api/v1/bundles", params={"q": "absent"})
        assert missing.json()["data"]["total"] == 0


def test_registered_rows_keep_registry_origin_and_status(settings: Settings) -> None:
    install(settings.data_dir)
    with api_client(settings) as client:
        register(client)

        listing = client.get("/api/v1/bundles").json()["data"]["items"]
        hello = [item for item in listing if item["id"] == "batteryland.hello"]
        assert len(hello) == 1
        assert hello[0]["origin"] == "registered"
        assert hello[0]["status"] == "enabled"


def test_unknown_bundle_uses_the_not_found_symbol(settings: Settings) -> None:
    with api_client(settings) as client:
        response = client.get("/api/v1/bundles/batteryland.missing")

    assert response.status_code == 404
    body = response.json()
    assert body["data"]["error"] == "not_found"
    assert "没有找到捆绑包" in body["message"]


def test_openapi_exposes_typed_bundle_summaries(settings: Settings) -> None:
    schema = create_app(settings).openapi()

    assert "/api/v1/bundles" in schema["paths"]
    assert "/api/v1/bundles/{bundle_id}" in schema["paths"]
    summary = schema["components"]["schemas"]["BundleSummary"]
    assert set(summary["properties"]) == {
        "id",
        "name",
        "version",
        "kind",
        "origin",
        "status",
        "verification",
    }
    assert set(summary["required"]) == set(summary["properties"])
    detail = schema["components"]["schemas"]["BundleDetail"]
    assert {"manifest", "versions"} <= set(detail["properties"])
    assert "BundleManifest" in schema["components"]["schemas"]
    assert "BundleVerification" in schema["components"]["schemas"]

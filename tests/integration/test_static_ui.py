"""The API serves the built single-page UI and leaves the API contract alone."""

from pathlib import Path

from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.config import Settings


def make_settings(tmp_path: Path, ui_dist: Path) -> Settings:
    source = tmp_path / "source"
    source.mkdir(exist_ok=True)
    return Settings(
        data_dir=tmp_path / "data",
        source_roots={"demo": source},
        ui_dist=ui_dist,
    )


def build_ui(ui_dist: Path) -> None:
    (ui_dist / "assets").mkdir(parents=True)
    (ui_dist / "assets" / "index-abc123.js").write_text("console.log('built')")
    (ui_dist / "index.html").write_text(
        '<!doctype html><html><body><div id="root">built ui</div></body></html>'
    )


def test_the_entry_page_is_not_cached_and_client_routes_fall_back(tmp_path):
    ui_dist = tmp_path / "dist"
    build_ui(ui_dist)
    with TestClient(create_app(make_settings(tmp_path, ui_dist))) as client:
        root = client.get("/")
        deep_link = client.get("/data/overview")

    assert root.status_code == 200
    assert "built ui" in root.text
    assert root.headers["cache-control"] == "no-cache"
    assert deep_link.status_code == 200
    assert "built ui" in deep_link.text
    assert deep_link.headers["cache-control"] == "no-cache"


def test_hashed_assets_are_served_with_immutable_caching(tmp_path):
    ui_dist = tmp_path / "dist"
    build_ui(ui_dist)
    with TestClient(create_app(make_settings(tmp_path, ui_dist))) as client:
        response = client.get("/assets/index-abc123.js")

    assert response.status_code == 200
    assert response.text == "console.log('built')"
    assert "max-age=31536000" in response.headers["cache-control"]
    assert "immutable" in response.headers["cache-control"]


def test_unknown_api_paths_still_answer_the_json_error(tmp_path):
    ui_dist = tmp_path / "dist"
    build_ui(ui_dist)
    with TestClient(create_app(make_settings(tmp_path, ui_dist))) as client:
        response = client.get("/api/v1/does-not-exist")

    assert response.status_code == 404
    body = response.json()
    assert body["code"] == 1002
    assert body["data"]["error"] == "not_found"


def test_docs_and_the_openapi_schema_are_unaffected(tmp_path):
    ui_dist = tmp_path / "dist"
    build_ui(ui_dist)
    app = create_app(make_settings(tmp_path, ui_dist))
    with TestClient(app) as client:
        docs = client.get("/docs")
        openapi = client.get("/openapi.json")

    assert docs.status_code == 200
    assert openapi.status_code == 200
    assert "/{full_path:path}" not in openapi.json()["paths"]
    assert "/health" not in openapi.json()["paths"]
    assert app.openapi()["paths"].keys() == openapi.json()["paths"].keys()


def test_a_missing_build_answers_root_with_a_plain_text_hint(tmp_path):
    ui_dist = tmp_path / "dist"
    with TestClient(create_app(make_settings(tmp_path, ui_dist))) as client:
        root = client.get("/")
        deep_link = client.get("/data/overview")

    assert root.status_code == 200
    assert root.headers["content-type"].startswith("text/plain")
    assert "has not been built" in root.text
    assert "--dev" in root.text
    assert deep_link.status_code == 404

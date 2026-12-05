"""Gzip negotiation for API JSON and the built UI, with precompressed assets."""

import gzip
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.api.compression import STATIC_GZIP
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
    (ui_dist / "assets" / "app-abc123.js").write_text("console.log('built');\n" * 300)
    (ui_dist / "assets" / "photo-abc123.png").write_bytes(
        b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 8
    )
    (ui_dist / "index.html").write_text(
        '<!doctype html><html><body><div id="root">built ui</div></body></html>'
    )


@pytest.fixture(autouse=True)
def clear_static_cache():
    STATIC_GZIP.clear()
    yield
    STATIC_GZIP.clear()


def test_api_json_is_compressed_only_when_gzip_is_accepted(tmp_path):
    ui_dist = tmp_path / "dist"
    build_ui(ui_dist)
    with TestClient(create_app(make_settings(tmp_path, ui_dist))) as client:
        identity = client.get("/openapi.json", headers={"Accept-Encoding": "identity"})
        compressed = client.get("/openapi.json", headers={"Accept-Encoding": "gzip"})
        refused = client.get("/openapi.json", headers={"Accept-Encoding": "gzip;q=0"})
        wildcard = client.get("/openapi.json", headers={"Accept-Encoding": "*"})

    assert identity.status_code == compressed.status_code == 200
    assert "content-encoding" not in identity.headers
    assert "content-encoding" not in refused.headers
    assert compressed.headers["content-encoding"] == "gzip"
    assert "accept-encoding" in compressed.headers["vary"].lower()
    assert int(compressed.headers["content-length"]) < len(identity.content)
    assert compressed.json() == identity.json()
    assert wildcard.headers["content-encoding"] == "gzip"
    assert wildcard.json() == identity.json()


def test_hashed_assets_are_compressed_once_and_keep_immutable_caching(tmp_path, monkeypatch):
    ui_dist = tmp_path / "dist"
    build_ui(ui_dist)
    calls = []
    original = gzip.compress

    def counting(data, *args, **kwargs):
        calls.append(len(data))
        return original(data, *args, **kwargs)

    monkeypatch.setattr("batteryland.api.compression.gzip.compress", counting)
    with TestClient(create_app(make_settings(tmp_path, ui_dist))) as client:
        first = client.get("/assets/app-abc123.js", headers={"Accept-Encoding": "gzip"})
        second = client.get("/assets/app-abc123.js", headers={"Accept-Encoding": "gzip"})
        identity = client.get("/assets/app-abc123.js", headers={"Accept-Encoding": "identity"})

    assert first.headers["content-encoding"] == "gzip"
    assert "accept-encoding" in first.headers["vary"].lower()
    assert "immutable" in first.headers["cache-control"]
    assert first.text == second.text == identity.text
    assert len(calls) == 1
    assert "content-encoding" not in identity.headers


def test_entry_page_is_compressed_and_client_routes_still_fall_back(tmp_path):
    ui_dist = tmp_path / "dist"
    build_ui(ui_dist)
    with TestClient(create_app(make_settings(tmp_path, ui_dist))) as client:
        root = client.get("/", headers={"Accept-Encoding": "gzip"})
        deep_link = client.get("/data/overview", headers={"Accept-Encoding": "gzip"})

    assert root.headers["content-encoding"] == "gzip"
    assert root.headers["cache-control"] == "no-cache"
    assert "built ui" in root.text
    assert deep_link.status_code == 200
    assert "built ui" in deep_link.text


def test_images_are_never_double_compressed(tmp_path):
    ui_dist = tmp_path / "dist"
    build_ui(ui_dist)
    with TestClient(create_app(make_settings(tmp_path, ui_dist))) as client:
        image = client.get("/assets/photo-abc123.png", headers={"Accept-Encoding": "gzip"})

    assert image.status_code == 200
    assert "content-encoding" not in image.headers
    assert image.headers["content-type"].startswith("image/png")

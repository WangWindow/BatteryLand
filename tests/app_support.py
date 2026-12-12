"""Shared application, settings and dataset scaffolding for API-level tests."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.config import Settings
from batteryland.db.database import Database


def make_settings(
    tmp_path: Path,
    *,
    data_dir: str = "platform",
    source_roots: dict[str, Path] | None = None,
    **overrides: Any,
) -> Settings:
    """Build settings with the same roots and data directory as the `settings` fixture."""
    if source_roots is None:
        source = tmp_path / "source"
        other = tmp_path / "other"
        source.mkdir(exist_ok=True)
        other.mkdir(exist_ok=True)
        source_roots = {"demo": source, "other": other}
    return Settings(data_dir=tmp_path / data_dir, source_roots=source_roots, **overrides)


def ui_settings(tmp_path: Path, ui_dist: Path) -> Settings:
    """Settings for tests that serve a built UI from a temporary dist directory."""
    source = tmp_path / "source"
    source.mkdir(exist_ok=True)
    return make_settings(
        tmp_path,
        data_dir="data",
        source_roots={"demo": source},
        ui_dist=ui_dist,
    )


def api_client(
    settings: Settings,
    *,
    start_monitor: bool = False,
    first_party_root: Path | None = None,
) -> TestClient:
    """Build an application and its test client in one call."""
    return TestClient(
        create_app(
            settings,
            start_monitor=start_monitor,
            first_party_root=first_party_root,
        )
    )


def open_database(path: Path) -> Database:
    """Open and initialize the SQLite database at `path`."""
    database = Database(path)
    database.initialize()
    return database


def setup_batteries(client: TestClient) -> tuple[str, list[str]]:
    """Create four batteries in the demo source and return them sorted by file name."""
    root = client.app.state.settings.source_roots["demo"]
    for name in "abcd":
        (root / f"{name}.pkl").write_bytes(name.encode())
    resources = client.app.state.container.resources
    source = resources.create_source("demo", "demo")
    resources.import_batteries(source["id"], [{"file_name": f"{name}.pkl"} for name in "abcd"])
    batteries = client.get("/api/v1/batteries").json()["data"]["items"]
    return source["id"], [
        item["id"] for item in sorted(batteries, key=lambda item: item["file_name"])
    ]


def selection(client: TestClient, source_id: str, battery_ids: list[str]) -> list[dict]:
    """Build the source selection payload used to create a split."""
    sources = client.get("/api/v1/data-sources", params={"page_size": 200}).json()["data"]["items"]
    source = next(item for item in sources if item["id"] == source_id)
    return [
        {
            "source_id": source_id,
            "expected_revision": source["revision"],
            "battery_ids": battery_ids,
        }
    ]

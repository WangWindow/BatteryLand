"""A root descriptor drives splits and labels through the real worker flow."""

import json
import time
from pathlib import Path

from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.config import Settings
from tests.analysis_support import write_battery_cell


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload), encoding="utf-8")


def test_descriptor_root_flows_through_catalog_splits_and_analysis(tmp_path: Path) -> None:
    root = tmp_path / "descriptor-data"
    write_battery_cell(root / "group" / "a.pkl")
    write_battery_cell(root / "group" / "b.pkl")
    labels = root / "metadata" / "Life labels"
    write_json(labels / "MICH_labels.json", {"a.pkl": 210, "b.pkl": 420})
    seen = root / "metadata" / "seen_unseen_labels"
    write_json(seen / "all_seen_unseen_labels.json", {"a.pkl": "seen", "b.pkl": "unseen"})
    write_json(
        root / "metadata" / "data_split" / "descriptor.json",
        {
            "dataset": "descriptor-demo",
            "train": ["a.pkl"],
            "val": ["b.pkl"],
            "test": [],
        },
    )
    write_json(
        root / "batteryland.datasets.json",
        {
            "schema": 1,
            "name": "Descriptor demo",
            "description": "Two tiny fixture cells",
            "owner": "tests",
            "version": "1",
            "labels": "metadata/Life labels",
            "seen_unseen_labels": "metadata/seen_unseen_labels",
            "splits": "metadata/data_split",
            "datasets": {"group": {"description": "Tiny cells", "category": "fixture"}},
        },
    )
    settings = Settings(
        data_dir=tmp_path / "state",
        source_roots={"descriptor": root},
        auto_index_catalog=False,
    )

    with TestClient(create_app(settings, start_monitor=False)) as client:
        container = client.app.state.container
        container.catalog_indexer.index()

        roots = client.get("/api/v1/dataset-roots").json()["data"]
        assert roots[0]["root_alias"] == "descriptor"
        descriptor = roots[0]["descriptor"]
        assert descriptor["name"] == "Descriptor demo"
        assert descriptor["datasets"] == [
            {"name": "group", "description": "Tiny cells", "category": "fixture"}
        ]
        assert descriptor["issues"] == []

        splits = client.get("/api/v1/splits", params={"page_size": 50}).json()["data"]["items"]
        assert [item["name"] for item in splits] == ["descriptor-demo"]

        container.battery_analysis.enqueue_index()
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            status = container.battery_analysis.index_status()
            if status["pending"] == 0 and status["analyzed"] == 2:
                break
            time.sleep(0.05)
        else:
            raise AssertionError(container.battery_analysis.index_status())

        batteries = client.get("/api/v1/batteries", params={"page_size": 50}).json()["data"][
            "items"
        ]
        by_name = {item["file_name"]: item for item in batteries}
        for name, expected in (("a.pkl", 210.0), ("b.pkl", 420.0)):
            response = client.get(f"/api/v1/batteries/{by_name[name]['id']}/analysis")
            assert response.status_code == 200, response.text
            assert response.json()["data"]["label"] == expected

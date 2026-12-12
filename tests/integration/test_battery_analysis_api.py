"""Platform analysis routes serve cached work, 202 while pending, and deduplicate."""

import csv
import hashlib
import io
import json
import sqlite3
import sys
import threading
import time
from dataclasses import replace
from pathlib import Path, PurePosixPath

import pytest
from fastapi.testclient import TestClient

from batteryland.app.config import Settings
from batteryland.common.errors import DomainError
from batteryland.datasets.batteries import contract
from batteryland.datasets.batteries import service as analysis_service
from batteryland.datasets.batteries.audit import integrity as integrity_rules
from batteryland.datasets.batteries.audit import manifest
from batteryland.datasets.batteries.audit import quality as quality_rules
from batteryland.datasets.batteries.reading import cell_io, incremental, rules
from batteryland.datasets.batteries.store.repository import SqlAnalysisRepository
from tests.app_support import api_client
from tests.support import example_cycle, write_battery_cell


class FakeRunner:
    """Compute worker payloads in-process so tests control timing."""

    def __init__(self, gate: threading.Event | None = None) -> None:
        self.gate = gate
        self.analyzed: list[str] = []
        self.lock = threading.Lock()
        self.stopped = False

    def run(self, request: dict) -> dict:
        if self.gate is not None:
            assert self.gate.wait(30), "Test never released the fake worker"
        path = Path(request["path"])
        data = cell_io.load_cell(path)
        digest = cell_io.file_sha256(path)
        action = request["action"]
        if action == "analyze":
            with self.lock:
                self.analyzed.append(request["file_name"])
            payload = rules.analysis_payload(
                data,
                str(request.get("source", "")),
                path.name,
                request.get("label"),
            )
            payload.update(
                quality_rules.cell_audit(data, request.get("label"), payload["metadata"])
            )
            payload["content_sha256"] = digest
            payload["schema_version"] = contract.SCHEMA_VERSION
            return payload
        cycles = cell_io.require_cycle_data(data)
        index = request["index"]
        if action == "samples":
            payload = rules.cycle_sample(
                cycles[index], index, request.get("max_points", contract.MAX_SAMPLE_POINTS)
            )
        else:
            payload = incremental.cycle_incremental(cycles[index], index)
        payload["content_sha256"] = digest
        return payload

    def stop(self) -> None:
        self.stopped = True


@pytest.fixture
def analysis_settings(settings: Settings, tmp_path: Path) -> Settings:
    provider = tmp_path / "provider"
    labels = provider / "datasets" / "batteryLife" / "Life labels"
    labels.mkdir(parents=True)
    (labels / "MICH_labels.json").write_text(json.dumps({"a.pkl": 21}), encoding="utf-8")
    (labels / "CALB_labels.json").write_text(json.dumps({"c.pkl": 50}), encoding="utf-8")
    return replace(settings, provider_root=provider, analysis_wait_seconds=2.0)


@pytest.fixture
def analysis_client(analysis_settings: Settings):
    with api_client(analysis_settings) as client:
        yield client


def register(client: TestClient, files: dict[str, str]) -> dict[str, str]:
    container = client.app.state.container
    source = container.resources.create_source("demo", "demo")
    container.resources.import_batteries(
        source["id"],
        [{"file_name": name, "relative_key": relative_key} for name, relative_key in files.items()],
    )
    items = container.resources.list_batteries({"source_id": source["id"]}, 1, 100)["items"]
    return {item["file_name"]: item["id"] for item in items}


def register_grouped(client: TestClient, files: dict[str, str]) -> dict[str, str]:
    """Create one platform source per top-level folder, like the catalog indexer."""
    container = client.app.state.container
    grouped: dict[str, list[dict[str, str]]] = {}
    for relative_key in files.values():
        folder = PurePosixPath(relative_key).parent.name
        grouped.setdefault(folder, []).append(
            {"file_name": PurePosixPath(relative_key).name, "relative_key": relative_key}
        )
    identities: dict[str, str] = {}
    for folder, entries in grouped.items():
        source = container.resources.create_source(folder, "demo")
        container.resources.import_batteries(source["id"], entries)
        for item in container.resources.list_batteries({"source_id": source["id"]}, 1, 100)[
            "items"
        ]:
            identities[f"{folder}/{item['file_name']}"] = item["id"]
    return identities


def install_runner(client: TestClient, runner: FakeRunner) -> None:
    client.app.state.container.battery_analysis.runner = runner


def start_index(client: TestClient, source_ids=None) -> dict:
    return client.app.state.container.battery_analysis.enqueue_index(source_ids)


def pause_index(client: TestClient) -> dict:
    return client.app.state.container.battery_analysis.pause()


def resume_index(client: TestClient) -> dict:
    return client.app.state.container.battery_analysis.resume()


def wait_for_index(client: TestClient, predicate, timeout: float = 10.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        data = client.get("/api/v1/batteries/analysis").json()["data"]
        if predicate(data):
            return data
        time.sleep(0.05)
    raise AssertionError("Analysis index did not reach the expected state")


def test_summary_cycles_and_cycle_projections(analysis_client, settings: Settings) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(
        root / "MICH" / "a.pkl",
        cycles=[example_cycle(1), example_cycle(3, sign=-1.0)],
        nominal_capacity_in_Ah=2.0,
        SOC_interval=[0.2, 0.8],
    )
    install_runner(analysis_client, FakeRunner())
    batteries = register(analysis_client, {"a.pkl": "MICH/a.pkl"})

    summary = analysis_client.get(f"/api/v1/batteries/{batteries['a.pkl']}/analysis")
    assert summary.status_code == 200
    data = summary.json()["data"]
    assert data["status"] == "ready"
    assert data["label"] == 21.0
    assert data["content_sha256"] and len(data["content_sha256"]) == 64
    assert data["cycle_count"] == 2
    assert data["cycle_min"] == 1
    assert data["cycle_max"] == 3
    assert data["metadata"]["form_factor"] is None
    assert data["trajectory"]["cycle"] == [1, 3]
    assert data["duplicate_count"] == 0

    cycles = analysis_client.get(
        f"/api/v1/batteries/{batteries['a.pkl']}/cycles", params={"start": 0, "end": 1}
    )
    assert cycles.status_code == 200
    assert cycles.json()["data"] == {
        "battery_id": batteries["a.pkl"],
        "start": 0,
        "end": 1,
        "total": 2,
        "number": [1],
        "discharge_ah": pytest.approx([0.238]),
        "charge_ah": pytest.approx([0.238]),
    }

    samples = analysis_client.get(f"/api/v1/batteries/{batteries['a.pkl']}/cycles/1/samples")
    assert samples.status_code == 200
    assert samples.json()["data"]["time_unit"] == "min"
    assert len(samples.json()["data"]["points"]) == 120

    incremental = analysis_client.get(
        f"/api/v1/batteries/{batteries['a.pkl']}/cycles/1/incremental-capacity"
    )
    assert incremental.status_code == 200
    assert incremental.json()["data"]["discharge"]["status"] == "ready"

    discharge = analysis_client.get(
        f"/api/v1/batteries/{batteries['a.pkl']}/cycles/1/incremental-capacity",
        params={"phase": "discharge"},
    )
    assert discharge.status_code == 200
    assert discharge.json()["data"]["phase"] == "discharge"
    assert discharge.json()["data"]["discharge"]["status"] == "ready"


def test_pending_reads_return_202_until_the_worker_finishes(analysis_client, settings) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    gate = threading.Event()
    install_runner(analysis_client, FakeRunner(gate))
    batteries = register(analysis_client, {"a.pkl": "MICH/a.pkl"})
    battery_id = batteries["a.pkl"]

    summary = analysis_client.get(f"/api/v1/batteries/{battery_id}/analysis")
    assert summary.status_code == 202
    assert summary.json()["data"]["status"] in {"queued", "running"}
    assert summary.json()["data"]["battery_id"] == battery_id

    cycles = analysis_client.get(f"/api/v1/batteries/{battery_id}/cycles")
    assert cycles.status_code == 202

    index = analysis_client.get("/api/v1/batteries/analysis").json()["data"]
    assert index["state"] in {"running", "idle"}
    assert index["pending"] == 1
    assert index["workers"] == 4
    assert index["active"] == 1
    assert index["active_files"] == ["a.pkl"]
    assert index["current"]["file_name"] == "a.pkl"

    gate.set()
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 1)
    assert analysis_client.get(f"/api/v1/batteries/{battery_id}/analysis").status_code == 200


def test_cycle_projections_return_202_while_analysis_is_pending(analysis_client, settings) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    gate = threading.Event()
    install_runner(analysis_client, FakeRunner(gate))
    batteries = register(analysis_client, {"a.pkl": "MICH/a.pkl"})
    battery_id = batteries["a.pkl"]

    samples = analysis_client.get(f"/api/v1/batteries/{battery_id}/cycles/0/samples")
    assert samples.status_code == 202
    assert samples.json()["data"]["status"] in {"queued", "running"}
    assert samples.json()["data"]["battery_id"] == battery_id

    incremental = analysis_client.get(
        f"/api/v1/batteries/{battery_id}/cycles/0/incremental-capacity",
        params={"phase": "charge"},
    )
    assert incremental.status_code == 202
    assert incremental.json()["data"]["status"] in {"queued", "running"}
    assert incremental.json()["data"]["battery_id"] == battery_id

    gate.set()
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 1)
    assert (
        analysis_client.get(f"/api/v1/batteries/{battery_id}/cycles/0/samples").status_code == 200
    )
    assert (
        analysis_client.get(
            f"/api/v1/batteries/{battery_id}/cycles/0/incremental-capacity"
        ).status_code
        == 200
    )


def test_bulk_jobs_pause_resume_and_trajectory_pages(analysis_client, settings) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    write_battery_cell(root / "CALB" / "b.pkl", cycles=[example_cycle(1)])
    install_runner(analysis_client, FakeRunner())
    batteries = register(analysis_client, {"a.pkl": "MICH/a.pkl", "b.pkl": "CALB/b.pkl"})

    paused = pause_index(analysis_client)
    assert paused["state"] == "paused"

    jobs = start_index(analysis_client)
    assert jobs["state"] == "paused"
    assert jobs["queued"] == 2
    time.sleep(0.2)
    blocked = analysis_client.get("/api/v1/batteries/analysis").json()["data"]
    assert blocked["analyzed"] == 0
    assert blocked["pending"] == 2
    assert blocked["workers"] == 4
    assert blocked["active_files"] == []

    resumed = resume_index(analysis_client)
    assert resumed["state"] in {"running", "idle"}
    complete = wait_for_index(analysis_client, lambda data: data["analyzed"] == 2)
    assert complete["pending"] == 0

    trajectories = analysis_client.post(
        "/api/v1/batteries/trajectories",
        json={"ids": [batteries["a.pkl"], batteries["b.pkl"]]},
        params={"limit": 1},
    )
    assert trajectories.status_code == 200
    page = trajectories.json()["data"]
    assert len(page["items"]) == 1
    assert page["items"][0]["status"] == "ready"
    assert page["items"][0]["points"]["cycle"] == [1, 3]
    assert page["items"][0]["content_sha256"]
    assert page["next_cursor"]

    second = analysis_client.get(
        "/api/v1/batteries/trajectories", params={"cursor": page["next_cursor"]}
    )
    assert second.status_code == 200
    assert second.json()["data"]["items"][0]["battery_id"] == batteries["b.pkl"]
    assert second.json()["data"]["next_cursor"] is None


def test_trajectory_pages_default_to_every_ready_analysis(analysis_client, settings) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    write_battery_cell(root / "CALB" / "b.pkl", cycles=[example_cycle(1)])
    install_runner(analysis_client, FakeRunner())
    register(analysis_client, {"a.pkl": "MICH/a.pkl", "b.pkl": "CALB/b.pkl"})

    empty = analysis_client.get("/api/v1/batteries/trajectories", params={"limit": 1})
    assert empty.status_code == 200
    assert empty.json()["data"] == {"items": [], "next_cursor": None}

    start_index(analysis_client)
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 2)

    first = analysis_client.get("/api/v1/batteries/trajectories", params={"limit": 1})
    assert first.status_code == 200
    page = first.json()["data"]
    assert [item["file_name"] for item in page["items"]] == ["b.pkl"]
    assert page["items"][0]["status"] == "ready"
    assert page["items"][0]["content_sha256"]
    assert page["next_cursor"]

    second = analysis_client.get(
        "/api/v1/batteries/trajectories",
        params={"cursor": page["next_cursor"], "limit": 1},
    )
    assert second.status_code == 200
    assert [item["file_name"] for item in second.json()["data"]["items"]] == ["a.pkl"]
    assert second.json()["data"]["next_cursor"] is None

    for body in ({}, {"ids": []}, None):
        posted = analysis_client.post(
            "/api/v1/batteries/trajectories", json=body, params={"limit": 2}
        )
        assert posted.status_code == 200
        assert [item["file_name"] for item in posted.json()["data"]["items"]] == [
            "b.pkl",
            "a.pkl",
        ]

    invalid = analysis_client.get(
        "/api/v1/batteries/trajectories", params={"cursor": "not-a-token"}
    )
    assert invalid.status_code == 409
    assert invalid.json()["data"]["error"] == "cursor_invalid"


def test_identical_copies_share_one_analysis_and_changes_invalidate(
    analysis_client, settings
) -> None:
    root = settings.source_roots["demo"]
    original = root / "MICH" / "a.pkl"
    write_battery_cell(original, cycles=[example_cycle(1), example_cycle(3)])
    duplicate = root / "total_MICH" / "b.pkl"
    duplicate.parent.mkdir(parents=True)
    duplicate.write_bytes(original.read_bytes())
    runner = FakeRunner()
    install_runner(analysis_client, runner)
    batteries = register(analysis_client, {"a.pkl": "MICH/a.pkl", "b.pkl": "total_MICH/b.pkl"})

    first = analysis_client.get(f"/api/v1/batteries/{batteries['a.pkl']}/analysis")
    assert first.status_code == 200
    assert first.json()["data"]["cycle_count"] == 2
    assert first.json()["data"]["content_sha256"]
    assert len(runner.analyzed) == 1

    linked = analysis_client.get(f"/api/v1/batteries/{batteries['b.pkl']}/analysis")
    assert linked.status_code == 200
    assert linked.json()["data"]["cycle_count"] == 2
    assert linked.json()["data"]["content_sha256"] == first.json()["data"]["content_sha256"]
    assert len(runner.analyzed) == 1
    assert linked.json()["data"]["duplicate_count"] == 1
    assert first.json()["data"]["duplicate_count"] == 0

    write_battery_cell(
        duplicate,
        cycles=[example_cycle(1), example_cycle(3), example_cycle(5)],
    )
    changed = analysis_client.get(f"/api/v1/batteries/{batteries['b.pkl']}/analysis")
    assert changed.status_code == 200
    assert changed.json()["data"]["cycle_count"] == 3
    assert len(runner.analyzed) == 2


def test_api_process_never_imports_the_worker_module(analysis_settings) -> None:
    assert "batteryland.datasets.batteries.pipeline.worker" not in sys.modules
    with api_client(analysis_settings) as client:
        assert client.get("/api/v1/batteries/analysis").status_code == 200
    assert "batteryland.datasets.batteries.pipeline.worker" not in sys.modules


def test_classifications_quality_and_integrity_routes(analysis_client, settings) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(
        root / "MICH" / "a.pkl",
        cycles=[example_cycle(1), example_cycle(3, sign=-1.0)],
        nominal_capacity_in_Ah=2.0,
        SOC_interval=[0.2, 0.8],
        cathode_material="NMC111",
        anode_material="graphite",
        form_factor="pouch",
        charge_protocol=[{"rate_in_C": 1.0}],
        discharge_protocol=[{"rate_in_C": 0.5}],
    )
    duplicate = root / "total_MICH" / "a.pkl"
    duplicate.parent.mkdir(parents=True)
    duplicate.write_bytes((root / "MICH" / "a.pkl").read_bytes())
    write_battery_cell(
        root / "CALB" / "c.pkl",
        cycles=[example_cycle(1)],
        nominal_capacity_in_Ah=0.4,
        SOC_interval=[0, 1],
        cathode_material="LFP",
        anode_material="graphite",
        form_factor="prismatic",
        charge_protocol=[{"start_soc": 0.1}],
        discharge_protocol=[{"voltage_in_V": 3.0}],
    )
    install_runner(analysis_client, FakeRunner())
    register_grouped(
        analysis_client,
        {
            "MICH/a.pkl": "MICH/a.pkl",
            "total_MICH/a.pkl": "total_MICH/a.pkl",
            "CALB/c.pkl": "CALB/c.pkl",
        },
    )
    start_index(analysis_client)
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 3)

    first = analysis_client.get("/api/v1/batteries/classifications", params={"limit": 2})
    assert first.status_code == 200
    page = first.json()["data"]
    assert [row["file_name"] for row in page["items"]] == ["c.pkl", "a.pkl"]
    assert page["next_cursor"] == "2"
    calb, mich = page["items"]

    assert calb["source_name"] == "CALB"
    assert calb["is_duplicate"] is False
    assert calb["label"] == 50.0
    assert calb["label_beyond_detail"] is True
    assert calb["cycle_count"] == 1
    assert calb["cycle_max"] == 1
    assert calb["nominal_capacity_ah"] == 0.4
    assert calb["categories"] == {
        "form_factor": "方形",
        "cathode": "LFP",
        "anode": "石墨",
        "capacity_band": "<0.5 Ah",
        "charge_protocol": "1 阶段",
        "charge_control_kind": "未识别数值控制",
        "discharge_protocol": "1 阶段",
        "discharge_control_kind": "电压",
        "soc": "0～100%",
    }
    assert calb["charge_rate_in_c"] is None
    assert calb["discharge_rate_in_c"] is None
    assert calb["valid_discharge_points"] == 1
    assert calb["protocol"]["charge"]["stage_count"] == 1
    assert calb["flags"] == [
        "label_outside_detailed_cycles",
        "charge_protocol_stage_without_numeric_control",
    ]
    assert calb["integrity_issues"] == 0

    assert mich["source_name"] == "MICH"
    assert mich["is_duplicate"] is False
    assert mich["label"] == 21.0
    assert mich["label_beyond_detail"] is True
    assert mich["categories"]["cathode"] == "NMC / NCM"
    assert mich["categories"]["capacity_band"] == "1.5～<3 Ah"
    assert mich["categories"]["soc"] == "20～80%"
    assert mich["categories"]["discharge_control_kind"] == "倍率"
    assert mich["charge_rate_in_c"] == 1.0
    assert mich["discharge_rate_in_c"] == 0.5
    assert mich["valid_discharge_points"] == 2
    assert mich["protocol"]["charge"]["control_kinds"] == ["rate_in_C"]
    assert mich["flags"] == ["label_outside_detailed_cycles"]

    second = analysis_client.get(
        "/api/v1/batteries/classifications",
        params={"cursor": page["next_cursor"], "limit": 2},
    )
    assert second.status_code == 200
    assert [row["source_name"] for row in second.json()["data"]["items"]] == ["total_MICH"]
    assert second.json()["data"]["items"][0]["is_duplicate"] is True
    assert second.json()["data"]["items"][0]["content_sha256"] == mich["content_sha256"]
    assert second.json()["data"]["next_cursor"] is None

    invalid = analysis_client.get(
        "/api/v1/batteries/classifications", params={"cursor": "not-a-number"}
    )
    assert invalid.status_code == 409
    assert invalid.json()["data"]["error"] == "cursor_invalid"

    filtered = analysis_client.get(
        "/api/v1/batteries/classifications",
        params={"source_ids": [calb["source_id"]]},
    )
    assert [row["file_name"] for row in filtered.json()["data"]["items"]] == ["c.pkl"]

    quality = analysis_client.get("/api/v1/batteries/quality").json()["data"]
    assert quality["complete"] is True
    assert quality["coverage"] == {
        "analyzed": 3,
        "total": 3,
        "failed": 0,
        "pending": 0,
    }
    assert quality["unique_cells"] == 2
    assert quality["protocol_review_cells"] == 1
    assert quality["flag_counts"]["label_outside_detailed_cycles"] == 2
    assert quality["flag_counts"]["charge_protocol_stage_without_numeric_control"] == 1
    assert quality["flag_labels"] == quality_rules.FLAG_LABELS
    assert [
        (row["source_name"], row["cells"], row["flagged"]) for row in quality["per_source"]
    ] == [("CALB", 1, 1), ("MICH", 1, 1)]

    integrity = analysis_client.get("/api/v1/batteries/integrity").json()["data"]
    assert integrity["complete"] is True
    assert integrity["window_records"] == 100
    assert integrity["summary"]["unique_cells"] == 2
    assert integrity["summary"]["at_least_window"] == 0
    assert integrity["summary"]["inspected_records"] == 3
    assert set(integrity["summary"]["fields"]) == set(integrity_rules.FIELDS)
    assert [
        (row["source_id"], row["source_name"], row["cells"]) for row in integrity["per_source"]
    ] == [
        (calb["source_id"], "CALB", 1),
        (mich["source_id"], "MICH", 1),
    ]


def test_manifest_requires_complete_coverage_and_counts_files_once(
    analysis_client, settings
) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(
        root / "MICH" / "a.pkl",
        nominal_capacity_in_Ah=2.0,
        SOC_interval=[0.2, 0.8],
        charge_protocol=[{"rate_in_C": 1.0}],
        discharge_protocol=[{"rate_in_C": 0.5}],
    )
    duplicate = root / "total_MICH" / "a.pkl"
    duplicate.parent.mkdir(parents=True)
    duplicate.write_bytes((root / "MICH" / "a.pkl").read_bytes())
    write_battery_cell(root / "CALB" / "c.pkl", cycles=[example_cycle(1)])
    install_runner(analysis_client, FakeRunner())
    register_grouped(
        analysis_client,
        {
            "MICH/a.pkl": "MICH/a.pkl",
            "total_MICH/a.pkl": "total_MICH/a.pkl",
            "CALB/c.pkl": "CALB/c.pkl",
        },
    )

    blocked = analysis_client.get("/api/v1/batteries/delivery-manifest.json")
    assert blocked.status_code == 409
    assert blocked.json()["data"]["error"] == "conflict"
    assert "3" in blocked.json()["message"]

    start_index(analysis_client)
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 3)

    response = analysis_client.get("/api/v1/batteries/delivery-manifest.json")
    assert response.status_code == 200
    assert "delivery_manifest.json" in response.headers["content-disposition"]
    document = response.json()
    assert document["schema_version"] == 1
    assert document["purpose"] == "descriptive_inventory_only"
    assert document["window_records"] == 100
    assert document["summary"]["unique_cells"] == 2
    assert len(document["cells"]) == 2
    assert [(cell["source"], cell["name"]) for cell in document["cells"]] == [
        ("CALB", "c.pkl"),
        ("MICH", "a.pkl"),
    ]
    assert document["summary"]["sources"] == [
        {
            "source": "CALB",
            "cells": 1,
            "with_label": 1,
            "at_least_100_records": 0,
            "numbered_1_to_100": 0,
            "label_beyond_detail": 1,
            "with_quality_flags": 1,
        },
        {
            "source": "MICH",
            "cells": 1,
            "with_label": 1,
            "at_least_100_records": 0,
            "numbered_1_to_100": 0,
            "label_beyond_detail": 1,
            "with_quality_flags": 1,
        },
    ]

    csv_response = analysis_client.get("/api/v1/batteries/delivery-manifest.csv")
    assert csv_response.status_code == 200
    assert "delivery_manifest.csv" in csv_response.headers["content-disposition"]
    assert csv_response.content.startswith(b"\xef\xbb\xbf")
    assert hashlib.sha256(csv_response.content).hexdigest() == document["csv_sha256"]
    rows = list(csv.reader(io.StringIO(csv_response.content.decode("utf-8-sig"))))
    assert rows[0] == list(manifest.CSV_COLUMNS)
    assert len(rows) == 3
    assert [f"{row[0]}/{row[1]}" for row in rows[1:]] == [
        "CALB/c.pkl",
        "MICH/a.pkl",
    ]


def test_older_schema_analyses_are_reanalyzed_on_demand(analysis_client, settings) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    runner = FakeRunner()
    install_runner(analysis_client, runner)
    batteries = register(analysis_client, {"a.pkl": "MICH/a.pkl"})
    battery_id = batteries["a.pkl"]

    assert analysis_client.get(f"/api/v1/batteries/{battery_id}/analysis").status_code == 200
    assert len(runner.analyzed) == 1

    with analysis_client.app.state.container.database.engine.begin() as connection:
        connection.exec_driver_sql("UPDATE battery_analyses SET schema_version = 1")

    stale_quality = analysis_client.get("/api/v1/batteries/quality").json()["data"]
    assert stale_quality["complete"] is False
    assert stale_quality["coverage"]["analyzed"] == 0
    assert stale_quality["coverage"]["pending"] == 1

    rediscovered = analysis_client.get(f"/api/v1/batteries/{battery_id}/analysis")
    assert rediscovered.status_code == 200
    assert rediscovered.json()["data"]["status"] == "ready"
    assert len(runner.analyzed) == 2
    assert analysis_client.get("/api/v1/batteries/quality").json()["data"]["complete"] is True


def test_broken_storage_pauses_the_index_instead_of_failing_every_battery(
    analysis_client, settings, monkeypatch
) -> None:
    root = settings.source_roots["demo"]
    names = [f"{letter}.pkl" for letter in "abcdef"]
    for index, name in enumerate(names, 1):
        write_battery_cell(root / "MICH" / name, cycles=[example_cycle(index)])
    install_runner(analysis_client, FakeRunner())
    register(analysis_client, {name: f"MICH/{name}" for name in names})
    service = analysis_client.app.state.container.battery_analysis
    real_apply = service._apply

    def broken_apply(task, result) -> None:
        raise DomainError("storage_corrupt", "Storage operation could not be completed") from (
            sqlite3.OperationalError("no such column: details")
        )

    monkeypatch.setattr(service, "_apply", broken_apply)
    start_index(analysis_client)

    paused = wait_for_index(
        analysis_client, lambda data: data["state"] == "paused" and data["active"] == 0
    )
    # Only in-flight tasks fail before the pause takes effect; the rest of the
    # queue waits instead of being failed one by one.
    workers = paused["workers"]
    failed = paused["failed"]
    assert 1 <= failed <= workers
    assert paused["pending"] == paused["queued"]
    assert paused["pending"] >= len(names) - workers
    assert "no such column: details" in paused["error"]

    monkeypatch.setattr(service, "_apply", real_apply)
    resumed = resume_index(analysis_client)
    assert resumed["error"] is None
    drained = wait_for_index(
        analysis_client, lambda data: data["queued"] == 0 and data["active"] == 0
    )
    assert drained["analyzed"] == len(names) - failed
    assert drained["failed"] == failed

    # Enqueueing again retries the batteries that failed while storage was broken.
    start_index(analysis_client)
    complete = wait_for_index(
        analysis_client, lambda data: data["analyzed"] == len(names) and data["active"] == 0
    )
    assert complete["failed"] == 0


def test_locked_storage_is_retried_before_a_battery_is_marked_failed(
    analysis_client, settings, monkeypatch
) -> None:
    monkeypatch.setattr(analysis_service, "STORAGE_RETRY_SECONDS", 0.01)
    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    install_runner(analysis_client, FakeRunner())
    register(analysis_client, {"a.pkl": "MICH/a.pkl"})
    service = analysis_client.app.state.container.battery_analysis
    real_apply = service._apply
    attempts: list[str] = []

    def briefly_locked_apply(task, result) -> None:
        attempts.append(task.request["file_name"])
        if len(attempts) < 3:
            raise DomainError("storage_busy", "Storage operation could not be completed") from (
                sqlite3.OperationalError("database is locked")
            )
        real_apply(task, result)

    monkeypatch.setattr(service, "_apply", briefly_locked_apply)
    start_index(analysis_client)

    complete = wait_for_index(
        analysis_client, lambda data: data["analyzed"] == 1 and data["active"] == 0
    )
    assert complete["failed"] == 0
    assert complete["error"] is None
    assert attempts == ["a.pkl", "a.pkl", "a.pkl"]


def test_recheck_skips_current_batteries_without_loading_analysis_rows(
    analysis_client, settings, monkeypatch
) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    runner = FakeRunner()
    install_runner(analysis_client, runner)
    register(analysis_client, {"a.pkl": "MICH/a.pkl"})
    service = analysis_client.app.state.container.battery_analysis
    service.enqueue_index()
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 1 and data["active"] == 0)

    calls: list[str] = []
    real_analysis = SqlAnalysisRepository.analysis

    def spy(self, content_sha256: str):
        calls.append(content_sha256)
        return real_analysis(self, content_sha256)

    monkeypatch.setattr(SqlAnalysisRepository, "analysis", spy)

    status = service.enqueue_index()
    assert calls == []
    assert status["job"] == {"total": 0, "done": 0, "up_to_date": 1}
    assert len(runner.analyzed) == 1
    assert status["queued"] == 0


def test_enqueue_writes_statuses_in_batches(analysis_client, settings, monkeypatch) -> None:
    root = settings.source_roots["demo"]
    names = {"a.pkl": "MICH/a.pkl", "b.pkl": "MICH/b.pkl", "c.pkl": "CALB/c.pkl"}
    for relative_key in names.values():
        write_battery_cell(root / relative_key)
    gate = threading.Event()
    install_runner(analysis_client, FakeRunner(gate))
    register(analysis_client, names)
    service = analysis_client.app.state.container.battery_analysis

    batches: list[int] = []
    real_save_statuses = SqlAnalysisRepository.save_statuses

    def spy_save_statuses(self, entries):
        batches.append(len(entries))
        return real_save_statuses(self, entries)

    def forbidden_save_status(self, *args, **kwargs):
        raise AssertionError("enqueue must batch its status writes")

    monkeypatch.setattr(SqlAnalysisRepository, "save_statuses", spy_save_statuses)
    monkeypatch.setattr(SqlAnalysisRepository, "save_status", forbidden_save_status)

    service.enqueue_index()
    assert batches == [3]
    monkeypatch.undo()
    gate.set()
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 3)
    service.cancel_index()


def test_job_counters_follow_enqueue_pause_resume_and_cancel(analysis_client, settings) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    write_battery_cell(root / "CALB" / "b.pkl")
    gate = threading.Event()
    install_runner(analysis_client, FakeRunner(gate))
    register(analysis_client, {"a.pkl": "MICH/a.pkl", "b.pkl": "CALB/b.pkl"})
    service = analysis_client.app.state.container.battery_analysis

    enqueued = service.enqueue_index(job_id="job-1")
    assert enqueued["job"] == {"total": 2, "done": 0, "up_to_date": 0}
    assert service.pause()["job"] == {"total": 2, "done": 0, "up_to_date": 0}

    # Resuming the same job must not forget or double-count its batches.
    assert service.enqueue_index(job_id="job-1")["job"] == {
        "total": 2,
        "done": 0,
        "up_to_date": 0,
    }
    assert service.resume()["job"] == {"total": 2, "done": 0, "up_to_date": 0}

    gate.set()
    complete = wait_for_index(
        analysis_client, lambda data: data["job"] is not None and data["job"]["done"] == 2
    )
    assert complete["job"] == {"total": 2, "done": 2, "up_to_date": 0}

    cancelled = service.cancel_index()
    assert cancelled["job"] is None


def test_forced_enqueue_requeues_current_batteries_while_normal_skips_them(
    analysis_client, settings
) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    runner = FakeRunner()
    install_runner(analysis_client, runner)
    register(analysis_client, {"a.pkl": "MICH/a.pkl"})
    service = analysis_client.app.state.container.battery_analysis

    service.enqueue_index(job_id="normal")
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 1)
    assert len(runner.analyzed) == 1

    skipped = service.enqueue_index(job_id="normal-recheck")
    assert skipped["job"] == {"total": 0, "done": 0, "up_to_date": 1}
    assert len(runner.analyzed) == 1

    gate = threading.Event()
    gated = FakeRunner(gate)
    install_runner(analysis_client, gated)
    forced = service.enqueue_index(force=True, job_id="forced")
    assert forced["job"] == {"total": 1, "done": 0, "up_to_date": 0}
    gate.set()
    complete = wait_for_index(
        analysis_client,
        lambda data: data["job"] is not None and data["job"]["done"] == 1,
    )
    assert complete["job"] == {"total": 1, "done": 1, "up_to_date": 0}
    assert len(gated.analyzed) == 1
    assert complete["analyzed"] == 1


def test_cancelling_a_forced_job_leaves_no_queued_statuses(analysis_client, settings) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    install_runner(analysis_client, FakeRunner())
    batteries = register(analysis_client, {"a.pkl": "MICH/a.pkl"})
    service = analysis_client.app.state.container.battery_analysis
    service.enqueue_index(job_id="initial")
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 1)

    gate = threading.Event()
    install_runner(analysis_client, FakeRunner(gate))
    service.enqueue_index(force=True, job_id="forced")
    service.cancel_index()

    container = analysis_client.app.state.container
    with container.database.unit_of_work() as unit:
        status = unit.analysis.status(batteries["a.pkl"])
    assert status["state"] == "ready"
    gate.set()


def test_classification_pages_split_duplicates_and_allow_a_thousand_rows(
    analysis_client, settings
) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(root / "CALB" / "a.pkl", cycles=[example_cycle(1)])
    duplicate = root / "MICH" / "a.pkl"
    duplicate.parent.mkdir(parents=True, exist_ok=True)
    duplicate.write_bytes((root / "CALB" / "a.pkl").read_bytes())
    install_runner(analysis_client, FakeRunner())
    register_grouped(
        analysis_client,
        {"CALB/a.pkl": "CALB/a.pkl", "MICH/a.pkl": "MICH/a.pkl"},
    )
    start_index(analysis_client)
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 2)

    first = analysis_client.get("/api/v1/batteries/classifications", params={"limit": 1})
    page = first.json()["data"]
    assert [row["source_name"] for row in page["items"]] == ["CALB"]
    assert page["items"][0]["is_duplicate"] is False
    assert page["next_cursor"] == "1"

    second = analysis_client.get(
        "/api/v1/batteries/classifications",
        params={"cursor": page["next_cursor"], "limit": 1},
    )
    next_page = second.json()["data"]
    assert [row["source_name"] for row in next_page["items"]] == ["MICH"]
    assert next_page["items"][0]["is_duplicate"] is True
    assert next_page["items"][0]["content_sha256"] == page["items"][0]["content_sha256"]
    assert next_page["next_cursor"] is None

    whole_page = analysis_client.get("/api/v1/batteries/classifications", params={"limit": 1000})
    assert whole_page.status_code == 200
    assert len(whole_page.json()["data"]["items"]) == 2
    assert whole_page.json()["data"]["next_cursor"] is None

    too_large = analysis_client.get("/api/v1/batteries/classifications", params={"limit": 1001})
    assert too_large.status_code == 422


def test_resuming_a_forced_job_after_a_restart_continues_with_what_remains(
    analysis_client, settings
) -> None:
    from batteryland.app.composition import build_scheduler

    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    write_battery_cell(root / "CALB" / "b.pkl")
    install_runner(analysis_client, FakeRunner())
    batteries = register(analysis_client, {"a.pkl": "MICH/a.pkl", "b.pkl": "CALB/b.pkl"})
    container = analysis_client.app.state.container
    service = container.battery_analysis

    first = analysis_client.get(f"/api/v1/batteries/{batteries['a.pkl']}/analysis")
    assert first.status_code == 200

    job = analysis_client.post("/api/v1/jobs/analysis-index", json={"force": True}).json()["data"]
    # The startup sweep pauses a running forced job; started_at proves it already ran.
    from batteryland.db.models import SchedulerJobRow

    with container.database.unit_of_work() as unit:
        row = unit.session.get(SchedulerJobRow, job["id"])
        assert row is not None
        row.state = "paused"
        row.started_at = "2026-01-01T00:00:00Z"
        row.error = "The analysis service restarted"
    assert (
        analysis_client.post(f"/api/v1/jobs/analysis-index/{job['id']}/resume").status_code == 200
    )

    gate = threading.Event()
    gated = FakeRunner(gate)
    install_runner(analysis_client, gated)
    scheduler = build_scheduler(container, data_dir=settings.data_dir, analysis=service)
    scheduler.tick()

    status = service.index_status()
    assert status["job"] == {"total": 1, "done": 0, "up_to_date": 1}
    row = container.scheduler.job(job["id"])
    assert row.state == "running"
    assert row.payload["force"] is True
    assert row.progress is not None and row.progress.job_total == 1

    gate.set()
    wait_for_index(
        analysis_client,
        lambda data: data["analyzed"] == 2 and data["job"]["done"] == 1,
    )


def capacity_cycle(number: int, capacity: float) -> dict:
    cycle = example_cycle(number)
    cycle["discharge_capacity_in_Ah"] = [capacity]
    return cycle


def test_cycles_max_points_is_opt_in_and_keeps_original_values(analysis_client, settings) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(
        root / "MICH" / "a.pkl",
        cycles=[capacity_cycle(number, 1.0 - number * 0.01) for number in range(1, 41)],
    )
    install_runner(analysis_client, FakeRunner())
    batteries = register(analysis_client, {"a.pkl": "MICH/a.pkl"})
    battery_id = batteries["a.pkl"]

    default = analysis_client.get(f"/api/v1/batteries/{battery_id}/cycles", params={"start": 0})
    assert default.status_code == 200
    full = default.json()["data"]
    assert set(full) == {
        "battery_id",
        "start",
        "end",
        "total",
        "number",
        "discharge_ah",
        "charge_ah",
    }
    assert full["total"] == 40
    assert full["number"] == list(range(1, 41))

    sampled = analysis_client.get(
        f"/api/v1/batteries/{battery_id}/cycles",
        params={"start": 0, "max_points": 9},
    )
    assert sampled.status_code == 200
    page = sampled.json()["data"]
    assert page["max_points"] == 9
    assert page["downsampled"] is True
    assert page["original_count"] == 40
    assert page["returned_count"] == len(page["number"])
    assert page["returned_count"] <= 9
    assert page["start"] == 0
    assert page["end"] == 40
    assert page["total"] == 40

    positions = [full["number"].index(number) for number in page["number"]]
    for field in ("number", "discharge_ah", "charge_ah"):
        assert page[field] == [full[field][index] for index in positions]
    # The global extrema of the discharge series survive the reduction.
    finite = [value for value in full["discharge_ah"] if value is not None]
    sampled_values = [value for value in page["discharge_ah"] if value is not None]
    assert min(sampled_values) == min(finite)
    assert max(sampled_values) == max(finite)

    no_op = analysis_client.get(
        f"/api/v1/batteries/{battery_id}/cycles",
        params={"start": 0, "max_points": 40},
    ).json()["data"]
    assert no_op["downsampled"] is False
    assert no_op["original_count"] == no_op["returned_count"] == 40
    assert no_op["number"] == full["number"]
    assert no_op["discharge_ah"] == full["discharge_ah"]
    assert no_op["charge_ah"] == full["charge_ah"]

    for invalid in (0, 1):
        response = analysis_client.get(
            f"/api/v1/batteries/{battery_id}/cycles",
            params={"max_points": invalid},
        )
        assert response.status_code == 422


def test_trajectory_max_points_shares_positions_and_rounds_percentages(
    analysis_client, settings
) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(
        root / "MICH" / "a.pkl",
        cycles=[capacity_cycle(number, 1.0 - number * 0.007) for number in range(1, 61)],
    )
    install_runner(analysis_client, FakeRunner())
    batteries = register(analysis_client, {"a.pkl": "MICH/a.pkl"})
    battery_id = batteries["a.pkl"]

    full_page = analysis_client.post(
        "/api/v1/batteries/trajectories",
        json={"ids": [battery_id]},
        params={"limit": 1},
    )
    assert full_page.status_code == 200
    full_item = full_page.json()["data"]["items"][0]
    assert full_item["status"] == "ready"
    assert "point_counts" not in full_item
    full_points = full_item["points"]
    assert all(
        isinstance(value, float) and value == round(value, 3)
        for value in full_points["relative"]
        if value is not None
    )
    # The summary keeps the stored precision; the trajectory endpoint rounds it.
    summary_points = analysis_client.get(f"/api/v1/batteries/{battery_id}/analysis").json()["data"][
        "trajectory"
    ]
    assert full_points["cycle"] == summary_points["cycle"]
    assert full_points["relative"] == [
        round(value, 3) if isinstance(value, float) else value
        for value in summary_points["relative"]
    ]
    assert any(
        stored != rounded
        for stored, rounded in zip(summary_points["relative"], full_points["relative"], strict=True)
        if isinstance(stored, float)
    )

    sampled_page = analysis_client.post(
        "/api/v1/batteries/trajectories",
        json={"ids": [battery_id]},
        params={"limit": 1, "max_points": 10},
    )
    assert sampled_page.status_code == 200
    body = sampled_page.json()["data"]
    assert body["max_points"] == 10
    item = body["items"][0]
    counts = item["point_counts"]
    assert counts["max_points"] == 10
    assert counts["downsampled"] is True
    assert counts["original_count"] == 60
    assert counts["returned_count"] == len(item["points"]["cycle"]) <= 10

    lookup = {
        cycle: relative
        for cycle, relative in zip(full_points["cycle"], full_points["relative"], strict=True)
    }
    assert all(cycle in lookup for cycle in item["points"]["cycle"])
    assert item["points"]["relative"] == [lookup[cycle] for cycle in item["points"]["cycle"]]
    assert len(item["points"]["cycle"]) == len(item["points"]["relative"])


def test_classification_floats_are_rounded_without_changing_types(
    analysis_client, settings
) -> None:
    root = settings.source_roots["demo"]
    cycle = example_cycle(1)
    cycle["discharge_capacity_in_Ah"] = [1.234567891]
    write_battery_cell(
        root / "MICH" / "a.pkl",
        cycles=[cycle],
        nominal_capacity_in_Ah=2.3456789,
        SOC_interval=[0.23456789, 0.87654321],
    )
    install_runner(analysis_client, FakeRunner())
    register(analysis_client, {"a.pkl": "MICH/a.pkl"})
    start_index(analysis_client)
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 1)

    item = analysis_client.get("/api/v1/batteries/classifications", params={"limit": 1}).json()[
        "data"
    ]["items"][0]
    assert item["first_discharge_ah"] == 1.235
    assert item["nominal_window_ah"] == round(2.3456789 * (0.87654321 - 0.23456789), 3)
    assert item["nominal_capacity_ah"] == 2.346
    assert isinstance(item["nominal_capacity_ah"], float)
    assert isinstance(item["nominal_window_ah"], float)
    assert set(item["protocol"]) == {"charge", "discharge"}


def test_quality_and_integrity_reuse_the_audit_cache_until_analysis_advances(
    analysis_client, settings, monkeypatch
) -> None:
    root = settings.source_roots["demo"]
    write_battery_cell(root / "MICH" / "a.pkl")
    install_runner(analysis_client, FakeRunner())
    register(analysis_client, {"a.pkl": "MICH/a.pkl"})
    start_index(analysis_client)
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 1)

    first_quality = analysis_client.get("/api/v1/batteries/quality").json()["data"]
    assert first_quality["unique_cells"] == 1
    assert analysis_client.get("/api/v1/batteries/integrity").status_code == 200

    audit_service = analysis_client.app.state.container.battery_audits
    original_rows = audit_service._rows

    def fail_rows(*args, **kwargs):
        raise AssertionError("quality/integrity must not decode rows on a cache hit")

    monkeypatch.setattr(audit_service, "_rows", fail_rows)
    cached_quality = analysis_client.get("/api/v1/batteries/quality").json()["data"]
    cached_integrity = analysis_client.get("/api/v1/batteries/integrity")
    assert cached_quality["unique_cells"] == 1
    assert cached_integrity.status_code == 200
    monkeypatch.setattr(audit_service, "_rows", original_rows)

    write_battery_cell(root / "CALB" / "b.pkl", cycles=[example_cycle(2)])
    install_runner(analysis_client, FakeRunner())
    container = analysis_client.app.state.container
    source = container.resources.find_source("demo", "")
    container.resources.import_batteries(
        source["id"], [{"file_name": "b.pkl", "relative_key": "CALB/b.pkl"}]
    )
    start_index(analysis_client)
    wait_for_index(analysis_client, lambda data: data["analyzed"] == 2)

    refreshed = analysis_client.get("/api/v1/batteries/quality").json()["data"]
    assert refreshed["unique_cells"] == 2
    assert refreshed["coverage"]["analyzed"] == 2
    refreshed_integrity = analysis_client.get("/api/v1/batteries/integrity").json()["data"]
    assert refreshed_integrity["coverage"]["analyzed"] == 2

"""Opt-in parity between the analysis worker and the legacy BatteryDataset."""

import hashlib
import json
import subprocess
import sys
from pathlib import Path

import pytest

from batteryland.data_layer.legacy.dataset import BatteryDataset
from batteryland.data_layer.legacy.scripts import audit_data_quality, audit_early_cycles
from batteryland.data_layer.legacy.scripts.build_catalog import json_value as catalog_json_value
from batteryland.datasets.analysis import rules

pytestmark = pytest.mark.training

ROOT = Path("/data/BatteryLife_Processed")
if not ROOT.is_dir():
    pytest.skip("BatteryLife dataset is not mounted", allow_module_level=True)

SOURCES = ("CALB", "MICH")


def run_worker(tmp_path: Path, request: dict) -> dict:
    request_path = tmp_path / "request.json"
    request_path.write_text(json.dumps(request), encoding="utf-8")
    result_path = request_path.with_suffix(".result.json")
    subprocess.run(
        [sys.executable, "-m", "batteryland.datasets.analysis.worker", str(request_path)],
        check=True,
        capture_output=True,
        text=True,
        timeout=600,
    )
    return json.loads(result_path.read_text("utf-8"))


def smallest_file(source: str) -> Path:
    return min((ROOT / source).glob("*.pkl"), key=lambda path: path.stat().st_size)


def test_worker_matches_legacy_on_two_real_sources(tmp_path: Path) -> None:
    dataset = BatteryDataset(ROOT)
    for source in SOURCES:
        path = smallest_file(source)
        name = path.name
        common = {"root": str(ROOT), "path": str(path)}

        expected = dataset.summary(source, name)
        raw = dataset.raw(source, name)
        analyzed = run_worker(
            tmp_path,
            {"action": "analyze", "label": expected["label"], **common},
        )
        assert analyzed["content_sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
        assert analyzed["cycle_count"] == expected["cycle_count"]
        assert analyzed["cycles"]["number"] == [row[0] for row in expected["cycles"]]
        assert analyzed["cycles"]["discharge_ah"] == [row[1] for row in expected["cycles"]]
        assert analyzed["cycles"]["charge_ah"] == [row[2] for row in expected["cycles"]]
        metadata = {field: catalog_json_value(raw.get(field)) for field in rules.META_FIELDS}
        assert analyzed["metadata"] == metadata
        assert analyzed["first_discharge_ah"] == expected["first_discharge_ah"]
        assert analyzed["nominal_window_ah"] == expected["nominal_window_ah"]

        numbers = [
            audit_early_cycles.cycle_number(cycle.get("cycle_number"))
            for cycle in raw["cycle_data"]
        ]
        valid = [number for number in numbers if number is not None]
        legacy_quality = audit_data_quality.inspect_cell(
            {
                "metadata_json": json.dumps(metadata),
                "label_value": expected["label"],
                "max_cycle": max(valid) if valid else None,
                "source": source,
                "name": name,
                "label_file": None,
                "cycle_count": expected["cycle_count"],
            }
        )
        assert analyzed["flags"] == legacy_quality["flags"]
        assert analyzed["protocol"] == legacy_quality["protocol"]
        assert analyzed["integrity"] == audit_early_cycles.inspect_data(raw)
        points = rules.trajectory_points(expected)[0]
        assert analyzed["trajectory"] == {
            "cycle": [None if point is None else point[0] for point in points or []],
            "relative": [None if point is None else point[1] for point in points or []],
        }

        samples = run_worker(tmp_path, {"action": "samples", "index": 0, **common})
        assert {
            key: value for key, value in samples.items() if key != "content_sha256"
        } == dataset.cycle(source, name, 0)

        incremental = run_worker(tmp_path, {"action": "incremental", "index": 0, **common})
        assert {
            key: value for key, value in incremental.items() if key != "content_sha256"
        } == dataset.incremental_capacity(source, name, 0)

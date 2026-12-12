"""Opt-in parity against a fixture captured from the retired legacy data layer.

The fixture records the legacy summary numbers, rounded cycle-array digests, one
cycle sample, one incremental-capacity payload, audit flags and the first-100-record
integrity fields for two real files. Regenerate it only from the old package while
that package still exists; the platform worker must keep matching it.
"""

import json
import subprocess
import sys
from pathlib import Path

import pytest

from tests.analysis_support import canonical_digest

pytestmark = pytest.mark.training

ROOT = Path("/data/BatteryLife_Processed")
FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "analysis_golden.json"
if not ROOT.is_dir():
    pytest.skip("BatteryLife dataset is not mounted", allow_module_level=True)


def run_worker(tmp_path: Path, request: dict) -> dict:
    request_path = tmp_path / "request.json"
    request_path.write_text(json.dumps(request), encoding="utf-8")
    result_path = request_path.with_suffix(".result.json")
    subprocess.run(
        [sys.executable, "-m", "batteryland.datasets.batteries.pipeline.worker", str(request_path)],
        check=True,
        capture_output=True,
        text=True,
        timeout=600,
    )
    return json.loads(result_path.read_text("utf-8"))


def test_worker_matches_the_legacy_golden_fixture(tmp_path: Path) -> None:
    document = json.loads(FIXTURE.read_text("utf-8"))
    assert document["schema_version"] == 1
    assert document["window_records"] == 100
    for entry in document["files"]:
        path = ROOT / entry["source"] / entry["name"]
        if not path.is_file():
            pytest.skip(f"Golden fixture file is absent: {path}")
        common = {"root": str(ROOT), "path": str(path)}
        analyzed = run_worker(
            tmp_path,
            {"action": "analyze", "label": entry["label"], **common},
        )
        summary = entry["summary"]
        assert analyzed["content_sha256"] == entry["sha256"]
        assert analyzed["schema_version"] == 2
        assert analyzed["cycle_count"] == summary["cycle_count"]
        numbers = analyzed["cycles"]["number"]
        assert (min(numbers) if numbers else None) == summary["cycle_min"]
        assert (max(numbers) if numbers else None) == summary["cycle_max"]
        assert analyzed["first_discharge_ah"] == pytest.approx(summary["first_discharge_ah"])
        assert analyzed["nominal_window_ah"] == pytest.approx(summary["nominal_window_ah"])
        assert {
            name: canonical_digest(analyzed["cycles"][name])
            for name in ("number", "discharge_ah", "charge_ah")
        } == entry["cycle_array_sha256"]
        assert analyzed["flags"] == entry["flags"]
        assert analyzed["integrity"] == entry["integrity"]

        samples = run_worker(
            tmp_path,
            {"action": "samples", "index": entry["sample_index"], **common},
        )
        assert (
            canonical_digest(
                {key: value for key, value in samples.items() if key != "content_sha256"}
            )
            == entry["sample_sha256"]
        )

        incremental = run_worker(
            tmp_path,
            {"action": "incremental", "index": entry["sample_index"], **common},
        )
        assert (
            canonical_digest(
                {key: value for key, value in incremental.items() if key != "content_sha256"}
            )
            == entry["incremental_sha256"]
        )

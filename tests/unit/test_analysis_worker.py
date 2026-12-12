"""The standalone worker honours its request protocol and the shared rules."""

import hashlib
import json
import pickle
import subprocess
import sys
from pathlib import Path

import pytest

from batteryland.datasets.batteries.reading import cell_io, incremental, rules
from tests.analysis_support import write_compressed_cell
from tests.support import example_cycle, write_battery_cell


def run_worker(tmp_path: Path, request: dict) -> tuple[int, dict | None]:
    request_path = tmp_path / "request.json"
    request_path.write_text(json.dumps(request), encoding="utf-8")
    result_path = request_path.with_suffix(".result.json")
    completed = subprocess.run(
        [sys.executable, "-m", "batteryland.datasets.batteries.pipeline.worker", str(request_path)],
        capture_output=True,
        text=True,
        timeout=120,
    )
    result = json.loads(result_path.read_text("utf-8")) if result_path.exists() else None
    return completed.returncode, result


def make_root(tmp_path: Path) -> tuple[Path, Path]:
    root = tmp_path / "root"
    path = write_battery_cell(
        root / "MATR" / "cell.pkl",
        cycles=[example_cycle(1), example_cycle(3, sign=-1.0), example_cycle(5)],
        nominal_capacity_in_Ah=2.0,
        SOC_interval=[0.2, 0.8],
        form_factor="pouch",
    )
    return root, path


def test_worker_analyze_returns_content_addressed_summary(tmp_path: Path) -> None:
    root, path = make_root(tmp_path)

    code, result = run_worker(
        tmp_path,
        {"action": "analyze", "root": str(root), "path": str(path), "source": "MATR"},
    )

    assert code == 0, result
    assert result["content_sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
    assert result["status"] == "ready"
    assert result["schema_version"] == 2
    assert result["cycle_count"] == 3
    assert result["cycles"]["number"] == [1, 3, 5]
    assert result["cycles"]["discharge_ah"] == pytest.approx([0.238, 0.238, 0.238])
    assert result["metadata"]["form_factor"] == "pouch"
    assert result["metadata"]["SOC_interval"] == [0.2, 0.8]
    assert result["first_discharge_ah"] == pytest.approx(0.238)
    assert result["nominal_window_ah"] == pytest.approx(1.2)
    assert result["trajectory"]["cycle"] == [1, 3, 5]
    assert result["protocol"]["charge"]["stage_count"] == 0
    assert result["flags"] == [
        "label_missing",
        "charge_protocol_missing",
        "discharge_protocol_missing",
    ]
    assert result["integrity"]["inspected_records"] == 3


def test_worker_samples_match_the_shared_cycle_layout(tmp_path: Path) -> None:
    root, path = make_root(tmp_path)
    cycles = cell_io.require_cycle_data(pickle.loads(path.read_bytes()))

    code, result = run_worker(
        tmp_path,
        {"action": "samples", "root": str(root), "path": str(path), "index": 1},
    )

    assert code == 0, result
    expected = rules.cycle_sample(cycles[1], 1)
    assert result["content_sha256"] == hashlib.sha256(path.read_bytes()).hexdigest()
    assert {key: value for key, value in result.items() if key != "content_sha256"} == expected
    assert result["time_unit"] == "min"
    assert result["points"][0] == [
        0.0,
        3.238,
        -1.0,
        0.0,
        0.0,
        25.0,
    ]


def test_worker_incremental_capacity_matches_the_shared_rules(tmp_path: Path) -> None:
    root, path = make_root(tmp_path)
    cycles = cell_io.require_cycle_data(pickle.loads(path.read_bytes()))

    code, result = run_worker(
        tmp_path,
        {"action": "incremental", "root": str(root), "path": str(path), "index": 1},
    )

    assert code == 0, result
    expected = incremental.cycle_incremental(cycles[1], 1)
    assert {key: value for key, value in result.items() if key != "content_sha256"} == expected
    assert result["charge"]["status"] == "unavailable"
    assert result["discharge"]["status"] == "ready"


def test_worker_reads_compressed_display_copies(tmp_path: Path) -> None:
    root, path = make_root(tmp_path)
    compressed = path.with_name("cell.pkl.xz")
    write_compressed_cell(pickle.loads(path.read_bytes()), compressed)

    code, result = run_worker(
        tmp_path,
        {"action": "samples", "root": str(root), "path": str(compressed), "index": 2},
    )

    assert code == 0, result
    assert result["number"] == 5
    assert result["points"]


def test_worker_refuses_paths_outside_the_allowed_root(tmp_path: Path) -> None:
    root, _ = make_root(tmp_path)
    outside = write_battery_cell(tmp_path / "outside.pkl")

    code, result = run_worker(
        tmp_path,
        {"action": "analyze", "root": str(root), "path": str(outside)},
    )

    assert code == 1
    assert result is not None
    assert result["status"] == "failed"
    assert "outside the allowed root" in result["error"]


def test_worker_reports_unreadable_files_as_json_errors(tmp_path: Path) -> None:
    root, _ = make_root(tmp_path)
    broken = root / "MATR" / "broken.pkl"
    broken.write_bytes(b"not a pickle")

    code, result = run_worker(
        tmp_path,
        {"action": "analyze", "root": str(root), "path": str(broken)},
    )

    assert code == 1
    assert result is not None
    assert result["status"] == "failed"
    assert result["error"]


def test_load_cell_with_digest_hashes_the_same_bytes(tmp_path: Path) -> None:
    root, path = make_root(tmp_path)
    data, digest = cell_io.load_cell_with_digest(path)
    assert digest == cell_io.file_sha256(path)
    assert len(data["cycle_data"]) == 3

    compressed = path.with_name("cell.pkl.xz")
    write_compressed_cell(pickle.loads(path.read_bytes()), compressed)
    compressed_data, compressed_digest = cell_io.load_cell_with_digest(compressed)
    assert compressed_digest == cell_io.file_sha256(compressed)
    assert len(compressed_data["cycle_data"]) == 3


def test_worker_reports_missing_resource_limits_clearly(tmp_path: Path) -> None:
    script = (
        "import batteryland.datasets.batteries.pipeline.worker as worker\n"
        "worker.resource = None\n"
        "try:\n"
        "    worker._restrict_resources({})\n"
        "except worker.WorkerError as exc:\n"
        "    assert 'RLIMIT_AS' in str(exc)\n"
        "else:\n"
        "    raise SystemExit('expected WorkerError')\n"
    )
    completed = subprocess.run(
        [sys.executable, "-c", script], capture_output=True, text=True, timeout=60
    )
    assert completed.returncode == 0, completed.stderr

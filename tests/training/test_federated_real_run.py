"""Opt-in acceptance: a tiny FedAvg run on the least busy GPU."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest
import yaml

from batteryland.app.config import DEFAULT_TRAINING_PYTHON
from batteryland.providers.deeplatform.federated.config import TASK_TYPE
from batteryland.providers.deeplatform.provider.identity import (
    PROVIDER_COMMIT,
    verify_identity,
)
from batteryland.providers.deeplatform.provider.seeds import initialize_runtime

ROOT = Path(__file__).resolve().parents[2]
PROVIDER = ROOT / "src" / "deeplatform"
RUNNER = ROOT / "src/batteryland/providers/deeplatform/federated/runner.py"
SOURCE = Path("/data/BatteryLife_Processed")

pytestmark = [pytest.mark.training, pytest.mark.gpu]


def _least_used_gpu() -> str | None:
    try:
        result = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=index,memory.used",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
    except OSError, subprocess.SubprocessError:
        return None
    if result.returncode != 0:
        return None
    candidates: list[tuple[int, str]] = []
    for line in result.stdout.splitlines():
        parts = [part.strip() for part in line.split(",")]
        if len(parts) != 2:
            continue
        try:
            candidates.append((int(parts[1]), parts[0]))
        except ValueError:
            continue
    return min(candidates)[1] if candidates else None


def _write_json(path: Path, value: object) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _source_file(name: str) -> Path:
    matches = sorted(SOURCE.rglob(name))
    if not matches:
        raise AssertionError(f"Selected battery file is missing: {name}")
    return matches[0]


def _stage_workspace(workspace: Path, selected: list[str]) -> None:
    """Stage the same read-only layout the platform's shared workspace provides.

    Production never runs the federated runner against an unprepared workspace:
    ``ensure_workspace`` writes the label folders, the merged seen/unseen file and
    the ``data/`` member links once.  This direct-runner acceptance test plays
    that staging role itself instead of relying on the old factory initializer.
    """
    for folder in ("Life labels", "seen_unseen_labels"):
        shutil.copytree(PROVIDER / "datasets/batteryLife" / folder, workspace / folder)
    seen = workspace / "seen_unseen_labels"
    merged: dict[str, object] = {}
    for path in sorted(seen.glob("*.json")):
        if path.name == "all_seen_unseen_labels.json":
            continue
        merged.update(json.loads(path.read_text(encoding="utf-8")))
    (seen / "all_seen_unseen_labels.json").write_text(
        json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    data = workspace / "data"
    data.mkdir()
    for name in selected:
        (data / name).symlink_to(_source_file(name))


def _shape_report(training_python: Path, run_directory: Path) -> dict[str, object]:
    script = """
import json
import sys
from pathlib import Path

import joblib
from safetensors.torch import load_file

run = Path(sys.argv[1])
def shapes(relative):
    state = load_file(str(run / relative), device="cpu")
    return {name: list(value.shape) for name, value in state.items()}

label_scaler = joblib.load(run / "checkpoint" / "best" / "label_scaler")
life_class_scaler = joblib.load(run / "checkpoint" / "best" / "life_class_scaler")
print(json.dumps({
    "best": shapes("checkpoint/best/model.safetensors"),
    "last": shapes("checkpoint/last/model.safetensors"),
    "round1": shapes("rounds/round-0001/model.safetensors"),
    "round2": shapes("rounds/round-0002/model.safetensors"),
    "label_mean": list(label_scaler.mean_),
    "life_mean": list(life_class_scaler.mean_),
}))
"""
    completed = subprocess.run(
        [str(training_python), "-c", script, str(run_directory)],
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert completed.returncode == 0, completed.stderr[-4000:]
    return json.loads(completed.stdout.strip().splitlines()[-1])


def _run_tiny_federated(
    tmp_path: Path, strategy_name: str, strategy_parameters: dict[str, object]
) -> None:
    if not SOURCE.is_dir() or not DEFAULT_TRAINING_PYTHON.is_file():
        pytest.skip("Federated acceptance requires BatteryLife data and the training runtime")
    gpu = _least_used_gpu()
    if gpu is None:
        pytest.skip("Federated acceptance requires nvidia-smi to select a GPU")
    training_python = Path(os.path.abspath(DEFAULT_TRAINING_PYTHON))
    assert verify_identity(PROVIDER) == PROVIDER_COMMIT

    split = json.loads(
        (PROVIDER / "datasets/batteryLife/data_split/CALCE.json").read_text(encoding="utf-8")
    )
    train = list(split["train"])
    val = list(split["val"])
    test = list(split["test"])
    if len(train) < 2 or not val or not test:
        pytest.skip("CALCE split is too small for a two-client acceptance run")
    selected = [train[0], train[1], val[0], test[0]]

    run_directory = tmp_path / "run"
    inputs = run_directory / "inputs"
    inputs.mkdir(parents=True)
    split_documents = {
        "client-1": {"dataset": "CALCE", "train": [train[0]], "val": [val[0]], "test": [test[0]]},
        "client-2": {"dataset": "CALCE", "train": [train[1]], "val": [val[0]], "test": [test[0]]},
        "val": {"dataset": "CALCE", "train": [], "val": [val[0]], "test": []},
        "test": {"dataset": "CALCE", "train": [], "val": [], "test": [test[0]]},
    }
    split_paths = {}
    for name, document in split_documents.items():
        path = inputs / f"{name}.json"
        _write_json(path, document)
        split_paths[name] = path

    workspace = tmp_path / "workspace"
    _stage_workspace(workspace, selected)

    config = {
        "mate": {"seed": 7, "device": "cuda:0", "experiment": "federated-tiny", "epochs": 1},
        "task": {"type": TASK_TYPE},
        "runtime": {
            "type": "accelerator",
            "name": "accelerator",
            "params": {"device": "@device"},
        },
        "datafactory": {
            "type": "BatteryLifeDatasetFactory",
            "params": {
                "dataset": "CALCE",
                "batch_size": 1,
                "num_workers": 0,
                "root_path": str(workspace),
                "seq_len": 1,
                "eval_cycle_min": 1,
                "eval_cycle_max": 10,
                "charge_discharge_len": 30,
                "early_cycle_threshold": 10,
                "weighted_loss": False,
                "split_file": str(split_paths["client-1"]),
            },
        },
        "model": {
            "type": "CPMLP",
            "name": "model",
            "params": {
                "d_ff": 16,
                "d_model": 16,
                "charge_discharge_length": 30,
                "early_cycle_threshold": 10,
                "dropout": 0,
                "e_layers": 1,
                "d_layers": 1,
            },
        },
        "optimizers": {
            "type": "adamBuilder",
            "name": "optimizer",
            "params": {"model": "@model", "lr": 0.001},
        },
        "schedulers": {
            "type": "oneCycleLRBuilder",
            "name": "scheduler",
            "params": {"train_epochs": "@epochs", "max_lr": 0.001},
        },
        "loss": {"type": "mse"},
        "metric": [
            {"type": "mape"},
            {"type": "accuracy", "name": "acc15", "params": {"k": 0.15}},
            {"type": "rmse"},
        ],
        "validate": {
            "type": "batteryLifeValidate",
            "params": {"used_metric": {"mape": "@mape", "acc15": "@acc15", "rmse": "@rmse"}},
        },
    }
    (run_directory / "config.yaml").write_text(
        yaml.safe_dump(config, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )
    federated = {
        "version": 1,
        "strategy": {"name": strategy_name, "parameters": strategy_parameters},
        "rounds": 2,
        "local_epochs": 1,
        "clients": [
            {"name": "client-1", "split_file": str(split_paths["client-1"])},
            {"name": "client-2", "split_file": str(split_paths["client-2"])},
        ],
        "val": str(split_paths["val"]),
        "test": str(split_paths["test"]),
        "initial_weights": None,
        "selection": {"stage": "validation", "metric": "mape", "direction": "lowest"},
    }
    _write_json(run_directory / "federated.json", federated)

    data_dir = tmp_path / "backend"
    runtime = data_dir / "plugins" / PROVIDER_COMMIT
    initialize_runtime(PROVIDER, runtime, PROVIDER_COMMIT)
    environment = os.environ | {
        "PYTHONPATH": os.pathsep.join([str(runtime), str(PROVIDER)]),
        "PYTHONDONTWRITEBYTECODE": "1",
        "MPLBACKEND": "Agg",
        "MPLCONFIGDIR": str(tmp_path / "matplotlib"),
        "XDG_CACHE_HOME": str(tmp_path / "cache"),
        "OMP_NUM_THREADS": "1",
        "CUDA_VISIBLE_DEVICES": gpu,
        # Production points this at the prepared workspace (shared or legacy),
        # which is also where the factory now reads its data/ links from.
        "BATTERYLAND_DATA_ROOT": str(workspace),
        "BATTERYLAND_ALLOWED_SOURCE_ROOTS": json.dumps([str(SOURCE.resolve())]),
    }
    console_path = run_directory / "console.log"
    command = [
        str(training_python),
        "-u",
        str(RUNNER),
        "--experiment-dir",
        str(run_directory),
        "--provider-root",
        str(PROVIDER),
        "--runtime-root",
        str(runtime),
    ]
    with console_path.open("wb") as output:
        completed = subprocess.run(
            command,
            cwd=runtime,
            env=environment,
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.STDOUT,
            timeout=600,
        )
    console = console_path.read_text(encoding="utf-8", errors="replace")
    assert completed.returncode == 0, console[-8000:]

    status = json.loads((run_directory / "status.json").read_text(encoding="utf-8"))
    assert status["status"] == "completed", console[-8000:]
    assert "Federated round 1/2" in console

    rows = [
        json.loads(line)
        for line in (run_directory / "metrics.jsonl").read_text(encoding="utf-8").splitlines()
        if line.strip()
    ]
    assert [row["epoch"] for row in rows] == [1, 2]
    assert all(row["train"]["loss"] >= 0 for row in rows)
    assert all(row["validation"]["mape"] >= 0 for row in rows)
    assert all(row["test"]["mape"] >= 0 for row in rows)

    result = json.loads((run_directory / "best_result.json").read_text(encoding="utf-8"))
    expected = min(rows, key=lambda row: row["validation"]["mape"])
    assert result["epoch"] == rows[-1]["epoch"]
    assert result["validation_best_round"] == expected["epoch"]
    assert result["selection_rule"] == "last_round"
    assert result["test_predictions_aggregation"] == "mean_by_battery"
    assert result["test_predictions"]

    clients = json.loads((run_directory / "federated_clients.json").read_text(encoding="utf-8"))
    assert clients["selection_rule"] == "lowest_validation_mape"
    assert clients["best_round"] == expected["epoch"]
    assert clients["last_round"] == 2
    for name, expected_round in (("best", clients["best_round"]), ("last", 2)):
        entry = clients["rounds"][name]
        assert entry["round"] == expected_round
        assert {item["name"] for item in entry["clients"]} == {"client-1", "client-2"}
        assert all(
            item["samples"] > 0 and "loss" in item["train"] and "mape" in item["evaluation"]
            for item in entry["clients"]
        )

    for directory in ("best", "last"):
        for filename in ("model.safetensors", "label_scaler", "life_class_scaler"):
            path = run_directory / "checkpoint" / directory / filename
            assert path.is_file() and path.stat().st_size > 0, path
    for round_number in (1, 2):
        path = run_directory / "rounds" / f"round-{round_number:04d}" / "model.safetensors"
        assert path.is_file() and path.stat().st_size > 0, path

    report = _shape_report(training_python, run_directory)
    best_shapes = report["best"]
    assert isinstance(best_shapes, dict) and best_shapes
    for key in ("last", "round1", "round2"):
        assert report[key] == best_shapes
    assert best_shapes["head_output.weight"] == [1, 16]
    assert len(report["label_mean"]) == 1
    assert len(report["life_mean"]) == 1


def test_tiny_fedavg_run_writes_ordinary_result_files(tmp_path: Path) -> None:
    _run_tiny_federated(tmp_path, "fedavg", {})


def test_tiny_scaffold_run_writes_ordinary_result_files(tmp_path: Path) -> None:
    _run_tiny_federated(tmp_path, "scaffold", {"scaffold_server_lr": 1.0})

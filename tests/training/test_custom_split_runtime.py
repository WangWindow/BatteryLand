"""Opt-in custom split acceptance through the isolated DeepPlatform runner."""

import json
import os
import time
from pathlib import Path

import pytest
import yaml

from batteryland.config import DEFAULT_TRAINING_PYTHON, Settings
from batteryland.experiments.training.gateway import DeeplatformGateway
from batteryland.experiments.training.materializer import ExecutionMaterializer
from batteryland.experiments.training.resources import BatteryFileResolver
from tests.support import calce_config

ROOT = Path(__file__).resolve().parents[2]
PROVIDER = ROOT / "src/deeplatform"
SOURCE = Path("/data/BatteryLife_Processed")


@pytest.mark.training
def test_custom_batterylife_split_runs_in_isolated_provider(
    tmp_path: Path, request: pytest.FixtureRequest
):
    if not SOURCE.is_dir() or not DEFAULT_TRAINING_PYTHON.is_file():
        pytest.skip("Custom split acceptance requires the configured BatteryLife data and runtime")

    settings = Settings(
        data_dir=tmp_path / "backend",
        source_roots={"battery-life": SOURCE},
        provider_root=PROVIDER,
        training_python=Path(os.path.abspath(DEFAULT_TRAINING_PYTHON)),
    )
    gateway = DeeplatformGateway(settings)
    request.addfinalizer(gateway.close)

    split = json.loads((PROVIDER / "datasets/batteryLife/data_split/CALCE.json").read_text())
    split["train"] = split["train"][:2]
    split["val"] = split["val"][:1]
    split["test"] = split["test"][:1]
    config = calce_config()
    config["mate"].update(device="cpu", epochs=1, experiment="custom-split-acceptance")
    config["datafactory"].update(type="BatteryLandBatteryLifeDatasetFactory")
    config["datafactory"]["params"].update(batch_size=1, num_workers=0)
    started = time.monotonic()
    assert gateway.validate_structure(config).get("valid")
    cold = time.monotonic() - started
    started = time.monotonic()
    assert gateway.validate_structure(config).get("valid")
    warm = time.monotonic() - started
    assert warm < 2.0, f"warm validation took {warm:.2f}s after a {cold:.2f}s first call"

    experiment_id = "custom-split-acceptance"
    experiment_root = settings.data_dir / "experiments" / experiment_id
    input_directory = experiment_root / "inputs"
    config["datafactory"]["params"]["split_file"] = str((input_directory / "split.json").resolve())
    members = [name for partition in ("train", "val", "test") for name in split[partition]]
    resolved = BatteryFileResolver(settings.source_roots).resolve(members)
    alias = resolved["source"]["root_alias"]
    source_root = settings.source_roots[alias]
    batteries = [
        {
            "battery_id": battery["file_name"],
            "source_id": alias,
            "root_alias": alias,
            "file_name": battery["file_name"],
            "relative_key": battery["relative_key"],
            "source_path": str((source_root / battery["relative_key"]).resolve()),
        }
        for battery in resolved["batteries"]
    ]
    data_pool = experiment_root / "data-pool"
    data_pool.mkdir(parents=True, exist_ok=True)
    for battery in batteries:
        link = data_pool / battery["file_name"]
        if not link.exists():
            link.symlink_to(battery["source_path"])
    resources = {
        "kind": "train",
        "splits": {
            "split": {
                "ref": {"id": "provider", "version": 1},
                "provider_split": split,
                "source_roots": [alias],
                "batteries": batteries,
                "data_pool": str(data_pool),
            }
        },
    }
    snapshot = {
        "native_config": config,
        "resources": resources,
        "provider_commit": gateway.identity(),
        "components": gateway.components(),
        "requested_device": "cpu",
    }
    materializer = ExecutionMaterializer(settings.data_dir / "experiments", settings.data_dir)
    materialized = materializer.materialize(
        experiment_id, "custom-split-acceptance-intent", snapshot
    )
    process = gateway.spawn(gateway.prepare(materialized))

    deadline = time.monotonic() + 240
    while time.monotonic() < deadline:
        observation = gateway.observe(process)
        if not observation["alive"]:
            break
        time.sleep(0.5)
    else:
        raise AssertionError("Custom split training did not finish within four minutes")

    run_directory = Path(process["directory"])
    status = json.loads((run_directory / "status.json").read_text())
    log = (run_directory / "console.log").read_text(errors="replace")[-8000:]
    assert status.get("status") == "completed", log
    saved_config = yaml.safe_load((run_directory / "config.yaml").read_text())
    assert saved_config["mate"]["device"] == "cpu"
    assert saved_config["datafactory"]["type"] == "BatteryLandBatteryLifeDatasetFactory"
    assert saved_config["datafactory"]["params"]["split_file"] == str(
        input_directory / "split.json"
    )
    assert json.loads((input_directory / "split.json").read_text()) == split


@pytest.mark.training
def test_xq_custom_split_runs_in_isolated_provider(tmp_path: Path, request: pytest.FixtureRequest):
    if not SOURCE.is_dir() or not DEFAULT_TRAINING_PYTHON.is_file():
        pytest.skip(
            "Custom XQ split acceptance requires the configured BatteryLife data and runtime"
        )

    settings = Settings(
        data_dir=tmp_path / "backend",
        source_roots={"battery-life": SOURCE},
        provider_root=PROVIDER,
        training_python=Path(os.path.abspath(DEFAULT_TRAINING_PYTHON)),
    )
    gateway = DeeplatformGateway(settings)
    request.addfinalizer(gateway.close)

    builtin = json.loads((PROVIDER / "datasets/batteryLife/data_split/MIX_large.json").read_text())
    split = {
        "dataset": "XQ_custom",
        "train": builtin["train"][:3],
        "val": builtin["val"][:1],
        "test": builtin["test"][:1],
    }
    config = yaml.safe_load((PROVIDER / "configs/thcbattery_v26.yaml").read_text(encoding="utf-8"))
    config["mate"].update(device="cpu", epochs=1, experiment="xq-custom-split-acceptance")
    config["datafactory"]["params"].update(dataset="XQ_custom", batch_size=2, num_workers=0)
    assert gateway.validate_structure(config).get("valid")

    experiment_id = "xq-custom-split-acceptance"
    experiment_root = settings.data_dir / "experiments" / experiment_id
    input_directory = experiment_root / "inputs"
    config["datafactory"]["params"]["split_file"] = str((input_directory / "split.json").resolve())
    members = [name for partition in ("train", "val", "test") for name in split[partition]]
    resolved = BatteryFileResolver(settings.source_roots).resolve(members)
    alias = resolved["source"]["root_alias"]
    source_root = settings.source_roots[alias]
    batteries = [
        {
            "battery_id": battery["file_name"],
            "source_id": alias,
            "root_alias": alias,
            "file_name": battery["file_name"],
            "relative_key": battery["relative_key"],
            "source_path": str((source_root / battery["relative_key"]).resolve()),
        }
        for battery in resolved["batteries"]
    ]
    data_pool = experiment_root / "data-pool"
    data_pool.mkdir(parents=True, exist_ok=True)
    for battery in batteries:
        link = data_pool / battery["file_name"]
        if not link.exists():
            link.symlink_to(battery["source_path"])
    resources = {
        "kind": "train",
        "splits": {
            "split": {
                "ref": {"id": "provider", "version": 1},
                "provider_split": split,
                "source_roots": [alias],
                "batteries": batteries,
                "data_pool": str(data_pool),
            }
        },
    }
    snapshot = {
        "native_config": config,
        "resources": resources,
        "provider_commit": gateway.identity(),
        "components": gateway.components(),
        "requested_device": "cpu",
    }
    materializer = ExecutionMaterializer(settings.data_dir / "experiments", settings.data_dir)
    materialized = materializer.materialize(
        experiment_id, "xq-custom-split-acceptance-intent", snapshot
    )
    process = gateway.spawn(gateway.prepare(materialized))

    deadline = time.monotonic() + 240
    while time.monotonic() < deadline:
        observation = gateway.observe(process)
        if not observation["alive"]:
            break
        time.sleep(0.5)
    else:
        raise AssertionError("XQ custom split training did not finish within four minutes")

    run_directory = Path(process["directory"])
    status = json.loads((run_directory / "status.json").read_text())
    log = (run_directory / "console.log").read_text(errors="replace")[-8000:]
    assert status.get("status") == "completed", log
    assert "3 train, 1 validation, 1 test samples" in log, log
    saved_config = yaml.safe_load((run_directory / "config.yaml").read_text())
    assert saved_config["mate"]["device"] == "cpu"
    assert saved_config["datafactory"]["type"] == "BatteryLifeXQDateset"
    assert saved_config["datafactory"]["params"]["split_file"] == str(
        input_directory / "split.json"
    )
    assert json.loads((input_directory / "split.json").read_text()) == split

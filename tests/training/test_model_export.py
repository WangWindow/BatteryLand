import hashlib
import json
import os
import subprocess
import time
from collections.abc import Generator
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
import yaml
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from batteryland.api.app import create_app
from batteryland.config import DEFAULT_TRAINING_PYTHON, Settings
from batteryland.db.models import (
    ArtifactRow,
    DocumentRow,
    ExperimentRow,
    ValidatedInputRow,
)
from batteryland.experiments.scheduler.factory import build_scheduler
from tests.app_support import make_settings
from tests.support import calce_config, register_split

pytestmark = pytest.mark.training


def _sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _prepare_artifacts(settings, root: Path) -> None:
    root.mkdir(parents=True)
    script = """
import sys
from pathlib import Path
import joblib
import numpy as np
import torch
from sklearn.preprocessing import StandardScaler
from safetensors.torch import save_file
sys.path.insert(0, sys.argv[1])
from core.register.autodiscover import autodiscover_components
autodiscover_components(("components",))
from core.register.registryhub import R
model = R.model.get("ExternalLinear")(early_cycle_threshold=4, charge_discharge_length=3)
state = {key: torch.linspace(-0.1, 0.1, value.numel()).reshape(value.shape)
         for key, value in model.state_dict().items()}
save_file(state, str(Path(sys.argv[2]) / "model.safetensors"))
joblib.dump(StandardScaler().fit(np.array([[100.0], [200.0]])), str(Path(sys.argv[2]) / "label_scaler"))
"""
    subprocess.run(
        [str(settings.training_python), "-c", script, str(settings.provider_root), str(root)],
        check=True,
        capture_output=True,
        timeout=120,
    )


def _insert_experiment(
    client, settings, root: Path, experiment_id: str, *, include_scaler: bool = True
) -> None:
    config = {
        "mate": {"device": "cpu"},
        "datafactory": {
            "params": {
                "dataset": "demo",
                "early_cycle_threshold": 4,
                "charge_discharge_len": 3,
            }
        },
        "model": {
            "type": "ExternalLinear",
            "params": {
                "early_cycle_threshold": 4,
                "charge_discharge_length": 3,
            },
        },
    }
    config_text = json.dumps(config)
    weights = root / "model.safetensors"
    scaler = root / "label_scaler"
    engine = client.app.state.container.database.engine
    with Session(engine) as session, session.begin():
        session.add(
            DocumentRow(
                id="export-document",
                kind="experiment",
                owner_id=experiment_id,
                version=1,
                sha256="0" * 64,
                storage_key="export-document",
                payload={},
            )
        )
    with Session(engine) as session, session.begin():
        session.add(
            ExperimentRow(
                id=experiment_id,
                name="Synthetic export",
                kind="train",
                state="succeeded",
                draft_document_id="export-document",
            )
        )
    with Session(engine) as session, session.begin():
        session.add(
            ValidatedInputRow(
                experiment_id=experiment_id,
                version=1,
                config_text=config_text,
                split_text="{}",
                config_sha256=hashlib.sha256(config_text.encode()).hexdigest(),
                split_sha256="0" * 64,
                config=config,
                split={"train": [], "val": [], "test": []},
                split_counts={"train": 0, "val": 0, "test": 0},
                receipt={},
                provider_commit="test",
            )
        )
        files = [("model.safetensors", weights)]
        if include_scaler:
            files.append(("label_scaler", scaler))
        for name, path in files:
            session.add(
                ArtifactRow(
                    experiment_id=experiment_id,
                    origin="deeplatform_process",
                    kind="checkpoint",
                    name=name,
                    relative_key=f"export/{name}",
                    sha256=_sha256(path),
                    size=path.stat().st_size,
                    availability="available",
                    is_directory=False,
                )
            )


def test_completed_experiment_exports_onnx_package(client, settings) -> None:
    check = subprocess.run(
        [
            str(settings.training_python),
            "-c",
            "import torch, onnx, onnxruntime, safetensors, joblib, sklearn, yaml",
        ],
        capture_output=True,
        timeout=120,
    )
    if check.returncode != 0:
        pytest.skip("Training/deploy environment is unavailable")
    experiment_id = str(uuid4())
    root = settings.data_dir / "export"
    _prepare_artifacts(settings, root)
    _insert_experiment(client, settings, root, experiment_id)

    response = client.get(f"/api/v1/experiments/{experiment_id}/export?precision=fp32")
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "application/zip"
    assert len(response.content) > 1000

    target = settings.data_dir / "export-test.zip"
    target.write_bytes(response.content)
    import zipfile

    with zipfile.ZipFile(target) as archive:
        names = set(archive.namelist())
        prefix = next(name for name in names if name.endswith("metadata.json"))
        metadata = json.loads(archive.read(prefix))
        assert metadata["model"]["type"] == "ExternalLinear"
        assert metadata["export"]["precision"] == "fp32"
        assert metadata["eol_scaler"]["applied_in_graph"] is True
        assert any(name.endswith("/model.onnx") for name in names)
        assert any(name.endswith("/infer.py") for name in names)
        assert any(name.endswith("/source/model.safetensors") for name in names)


def test_weights_only_room_checkpoint_refuses_export_without_scaler(client, settings) -> None:
    """A room's valid weights-only checkpoint is not an ONNX export bundle."""
    import numpy as np
    from safetensors.numpy import save

    experiment_id = str(uuid4())
    root = settings.data_dir / "export"
    root.mkdir(parents=True)
    (root / "model.safetensors").write_bytes(save({"weight": np.array([1.0], dtype=np.float32)}))
    _insert_experiment(client, settings, root, experiment_id, include_scaler=False)

    response = client.get(f"/api/v1/experiments/{experiment_id}/export?precision=fp32")
    assert response.status_code == 409
    assert response.json()["data"]["error"] == "integration_precondition_failed"
    assert "label_scaler" in response.json()["message"]
    assert not list(settings.data_dir.rglob("*.zip"))


ROOT = Path(__file__).resolve().parents[2]
PROVIDER = ROOT / "src/deeplatform"
SOURCE = Path("/data/BatteryLife_Processed")


@contextmanager
def platform(settings: Settings) -> Generator[tuple[TestClient, Any, Any]]:
    app = create_app(settings, start_monitor=False)
    with TestClient(app) as client:
        container = app.state.container
        scheduler = build_scheduler(container, data_dir=settings.data_dir)
        yield client, container, scheduler


def _settings(tmp_path: Path) -> Settings:
    return make_settings(
        tmp_path,
        data_dir="runtime",
        source_roots={"battery-life": SOURCE},
        provider_root=PROVIDER,
        training_python=Path(os.path.abspath(DEFAULT_TRAINING_PYTHON)),
        validation_secret="real-local-secret",
        auto_index_catalog=False,
    )


def _submit(client: TestClient, name: str, config: dict, split: dict) -> str:
    config_text = yaml.safe_dump(config, allow_unicode=True, sort_keys=False)
    validation = client.post(
        "/api/v1/training/validation",
        json={
            "config_text": config_text,
            "split_id": split["split"]["id"],
            "split_version": split["split"]["version"],
        },
    )
    assert validation.status_code == 200, validation.text
    validated = validation.json()["data"]
    assert validated["valid"] and validated["execution_supported"], validated
    created = client.post(
        "/api/v1/validated-experiments",
        json={
            "name": name,
            "config_text": config_text,
            "split_text": validated["split_text"],
            "split_id": split["split"]["id"],
            "split_version": split["split"]["version"],
            "receipt": validated["receipt"],
        },
    )
    assert created.status_code == 201, created.text
    identity = created.json()["data"]["id"]
    submitted = client.post(f"/api/v1/validated-experiments/{identity}/submit")
    assert submitted.status_code == 202, submitted.text
    return identity


def _wait(client: TestClient, scheduler: Any, identity: str, timeout: float) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        scheduler.tick()
        value = client.get(f"/api/v1/validated-experiments/{identity}/status").json()["data"]
        if value["state"] in {
            "succeeded",
            "failed",
            "stopped",
            "cancelled",
            "needs_reconciliation",
        }:
            assert value["state"] == "succeeded", value
            return
        time.sleep(0.3)
    raise AssertionError("Real export training did not finish in time")


def _export(client: TestClient, identity: str) -> tuple[dict, dict[str, int]]:
    response = client.get(f"/api/v1/experiments/{identity}/export?precision=fp32")
    assert response.status_code == 200, response.text
    target = Path(client.app.state.settings.data_dir) / "acceptance-export.zip"
    target.write_bytes(response.content)
    import zipfile

    with zipfile.ZipFile(target) as archive:
        prefix = next(name for name in archive.namelist() if name.endswith("metadata.json"))
        metadata = json.loads(archive.read(prefix))
        sizes = {
            Path(name).name: archive.getinfo(name).file_size
            for name in archive.namelist()
            if name.endswith((".onnx", ".zip"))
            or Path(name).name in {"model.onnx", "example_input.npz"}
        }
    return metadata, sizes


def _calce_split(settings: Settings) -> dict:
    split = json.loads((PROVIDER / "datasets/batteryLife/data_split/CALCE.json").read_text())
    return register_split(
        settings,
        split["dataset"],
        tuple(name for partition in ("train", "val", "test") for name in split[partition]),
        {partition: tuple(split[partition]) for partition in ("train", "val", "test")},
        root_alias="battery-life",
    )


def _prefix_split(settings: Settings, name: str, source: str, counts: tuple[int, int, int]) -> dict:
    builtin = json.loads((PROVIDER / f"datasets/batteryLife/data_split/{source}.json").read_text())
    partitions = {
        "train": tuple(builtin["train"][: counts[0]]),
        "val": tuple(builtin["val"][: counts[1]]),
        "test": tuple(builtin["test"][: counts[2]]),
    }
    return register_split(
        settings,
        name,
        tuple(member for partition in ("train", "val", "test") for member in partitions[partition]),
        partitions,
        root_alias="battery-life",
    )


def _one_epoch(config: dict, name: str) -> dict:
    config["mate"].update(device="auto", epochs=1, experiment=name, save_stopping_checkpoint=True)
    for component in config.get("others", []):
        if component.get("type") == "earlystop":
            component["params"]["enable"] = False
    return config


@pytest.mark.gpu
def test_real_cpmlp_export_uses_pipeline_and_matches_graph(tmp_path: Path) -> None:
    if not SOURCE.is_dir():
        pytest.skip("Real export requires the configured BatteryLife data")
    settings = _settings(tmp_path)
    split = _calce_split(settings)
    config = _one_epoch(calce_config(), "export-cpmlp")
    config["datafactory"]["params"]["num_workers"] = 0
    with platform(settings) as (client, _container, scheduler):
        identity = _submit(client, "export-cpmlp", config, split)
        _wait(client, scheduler, identity, timeout=420)
        metadata, sizes = _export(client, identity)
    assert metadata["model"]["type"] == "CPMLP"
    assert metadata["pipeline"]["used"] is True
    assert metadata["inputs"]["cycle_curve_data"]["shape"] == ["batch", 100, 3, 300]
    assert metadata["eol_scaler"]["applied_in_graph"] is True
    assert metadata["export"]["verification"]["passed"] is True
    assert metadata["export"]["exporter"] in {"dynamo", "legacy"}
    assert metadata["export"]["opset"] >= 18
    assert sizes["model.onnx"] > 1_000_000


@pytest.mark.gpu
def test_real_cptransformer_export_uses_pipeline(tmp_path: Path) -> None:
    if not SOURCE.is_dir():
        pytest.skip("Real export requires the configured BatteryLife data")
    settings = _settings(tmp_path)
    split = _prefix_split(settings, "MATR_small", "MATR", (6, 2, 2))
    config = yaml.safe_load((PROVIDER / "configs/matr.yaml").read_text(encoding="utf-8"))
    config = _one_epoch(config, "export-cptransformer")
    config["datafactory"]["type"] = "BatteryLifeDatasetFactory"
    config["datafactory"]["params"].update(dataset="MATR_small", batch_size=8, num_workers=0)
    with platform(settings) as (client, _container, scheduler):
        identity = _submit(client, "export-cptransformer", config, split)
        _wait(client, scheduler, identity, timeout=420)
        metadata, sizes = _export(client, identity)
    assert metadata["model"]["type"] == "CPTransformer"
    assert metadata["pipeline"]["used"] is True
    assert metadata["inputs"]["cycle_curve_data"]["shape"] == ["batch", 100, 3, 300]
    assert metadata["eol_scaler"]["applied_in_graph"] is True
    assert metadata["export"]["verification"]["passed"] is True
    assert sizes["model.onnx"] > 1_000_000


@pytest.mark.gpu
def test_real_thcbatteryv26_export_keeps_raw_scaler(tmp_path: Path) -> None:
    if not SOURCE.is_dir():
        pytest.skip("Real export requires the configured BatteryLife data")
    settings = _settings(tmp_path)
    split = _prefix_split(settings, "MIX_large_custom", "MIX_large", (8, 2, 2))
    config = yaml.safe_load((PROVIDER / "configs/thcbattery_v26.yaml").read_text(encoding="utf-8"))
    config = _one_epoch(config, "export-thcbatteryv26")
    config["datafactory"]["params"].update(dataset="MIX_large_custom", batch_size=2, num_workers=0)
    with platform(settings) as (client, _container, scheduler):
        identity = _submit(client, "export-thcbatteryv26", config, split)
        _wait(client, scheduler, identity, timeout=420)
        metadata, sizes = _export(client, identity)
    assert metadata["model"]["type"] == "THCBatteryV2.6"
    assert metadata["pipeline"]["used"] is True
    assert metadata["inputs"]["cycle_curve_data"]["shape"] == ["batch", 100, 2, 6, 128]
    assert metadata["eol_scaler"]["applied_in_graph"] is False
    assert "xq_log_eol_" in metadata["eol_scaler"]["attributes"]
    assert metadata["export"]["verification"]["passed"] is True
    assert sizes["model.onnx"] > 500_000

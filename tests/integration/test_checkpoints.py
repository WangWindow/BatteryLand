"""Checkpoint bundle management, binding and run registration."""

import json
import time
from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import uuid4

import yaml
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from batteryland.api.app import create_app
from batteryland.db.models import (
    ArtifactRow,
    DocumentRow,
    ExperimentRow,
    ValidatedInputRow,
)
from batteryland.experiments.results.storage import LocalResultFiles
from batteryland.experiments.scheduler.factory import build_scheduler
from batteryland.providers.deeplatform.gateway import PROVIDER_COMMIT
from tests.support import register_split
from tests.waits import LIVENESS_TIMEOUT

SPLIT_FILES = ("a.pkl", "b.pkl", "c.pkl")
SPLIT_PARTITIONS = {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)}
TRAIN_CONFIG = """mate:
  seed: 7
  device: auto
  experiment: checkpoint
task:
  type: BatteryLifeRun
datafactory:
  type: BatteryLifeDatasetFactory
  params:
    dataset: custom
model:
  type: CPMLP
  params:
    d_model: 8
    d_ff: 8
"""


def safetensors_blob(tag: int) -> bytes:
    payload = json.dumps({"tag": tag}, separators=(",", ":")).encode()
    return len(payload).to_bytes(8, "little") + payload


def config_for(task: str) -> str:
    document = yaml.safe_load(TRAIN_CONFIG)
    document["task"]["type"] = task
    return yaml.safe_dump(document, allow_unicode=True, sort_keys=False)


def configure(settings):
    configured = replace(settings, validation_secret="checkpoint-secret")
    split = register_split(configured, "custom", SPLIT_FILES, SPLIT_PARTITIONS, root_alias="demo")[
        "split"
    ]
    return configured, split


def stub_gateway(client: TestClient) -> Any:
    gateway = client.app.state.container.training_runs.gateway
    gateway.identity = lambda: PROVIDER_COMMIT
    gateway.validate_structure = lambda config: {"valid": True, "components": []}
    gateway.check_checkpoint = lambda config, path: {"matches": True, "differences": []}
    return gateway


def model_component(client: TestClient) -> str:
    catalog = client.get("/api/v1/components").json()["data"]
    return next(
        item["id"] for item in catalog if item["scope"] == "model" and item["type"] == "cpmlp"
    )


def upload(
    client: TestClient,
    component_id: str,
    *,
    tag: int,
    scalers: bool = False,
    name: str | None = None,
    description: str | None = None,
    source_experiment_id: str | None = None,
) -> dict[str, Any]:
    files = {"file": ("weights.safetensors", safetensors_blob(tag), "application/octet-stream")}
    if scalers:
        files["label_scaler"] = ("label_scaler", b"label", "application/octet-stream")
        files["life_class_scaler"] = (
            "life_class_scaler",
            b"life",
            "application/octet-stream",
        )
    data = {"component_id": component_id}
    if name is not None:
        data["name"] = name
    if description is not None:
        data["description"] = description
    if source_experiment_id is not None:
        data["source_experiment_id"] = source_experiment_id
    response = client.post("/api/v1/checkpoints", data=data, files=files)
    assert response.status_code == 201, response.text
    return response.json()["data"]


def validate(
    client: TestClient, config: str, split: dict[str, Any], checkpoint_id: str | None
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "config_text": config,
        "split_id": split["id"],
        "split_version": split["version"],
    }
    if checkpoint_id is not None:
        body["checkpoint_id"] = checkpoint_id
    response = client.post("/api/v1/training/validation", json=body)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def create(
    client: TestClient,
    config: str,
    split: dict[str, Any],
    validated: dict[str, Any],
    name: str,
) -> str:
    body = {
        "name": name,
        "config_text": config,
        "split_text": validated["split_text"],
        "split_id": split["id"],
        "split_version": split["version"],
        "receipt": validated["receipt"],
    }
    if validated.get("checkpoint"):
        body["checkpoint_id"] = validated["checkpoint"]["id"]
    response = client.post("/api/v1/validated-experiments", json=body)
    assert response.status_code == 201, response.text
    return response.json()["data"]["id"]


def test_upload_lists_metadata_and_downloads_each_file(settings):
    configured, _ = configure(settings)
    with TestClient(create_app(configured, start_monitor=False)) as client:
        component_id = model_component(client)
        bundle = upload(
            client,
            component_id,
            tag=1,
            scalers=True,
            name="baseline weights",
            description="one epoch",
        )
        assert bundle["origin"] == "upload"
        assert bundle["name"] == "baseline weights"
        assert bundle["description"] == "one epoch"
        assert bundle["component"]["id"] == component_id
        assert {(item["role"], item["name"]) for item in bundle["files"]} == {
            ("weights", "model.safetensors"),
            ("label_scaler", "label_scaler"),
            ("life_class_scaler", "life_class_scaler"),
        }
        detail = client.get(f"/api/v1/checkpoints/{bundle['id']}")
        assert detail.status_code == 200, detail.text
        assert detail.json()["data"]["id"] == bundle["id"]
        listing = client.get("/api/v1/checkpoints", params={"component_id": component_id}).json()[
            "data"
        ]
        assert listing["total"] == 1
        assert listing["items"][0]["experiments"] == []
        for role in ("weights", "label_scaler", "life_class_scaler"):
            response = client.get(f"/api/v1/checkpoints/{bundle['id']}/files/{role}")
            assert response.status_code == 200
        updated = client.patch(
            f"/api/v1/checkpoints/{bundle['id']}",
            json={"name": "renamed", "description": "changed"},
        )
        assert updated.status_code == 200, updated.text
        assert updated.json()["data"]["name"] == "renamed"
        assert updated.json()["data"]["description"] == "changed"


def test_duplicate_weights_are_refused_and_name_the_existing_bundle(settings):
    configured, _ = configure(settings)
    with TestClient(create_app(configured, start_monitor=False)) as client:
        component_id = model_component(client)
        first = upload(client, component_id, tag=2, name="first")
        response = client.post(
            "/api/v1/checkpoints",
            data={"component_id": component_id},
            files={
                "file": (
                    "weights.safetensors",
                    safetensors_blob(2),
                    "application/octet-stream",
                )
            },
        )
        assert response.status_code == 409, response.text
        assert response.json()["data"]["details"]["checkpoint_id"] == first["id"]
        assert first["name"] in response.json()["message"]


def test_invalid_weights_format_is_rejected(settings):
    configured, _ = configure(settings)
    with TestClient(create_app(configured, start_monitor=False)) as client:
        component_id = model_component(client)
        response = client.post(
            "/api/v1/checkpoints",
            data={"component_id": component_id},
            files={"file": ("weights.safetensors", b"not-a-header", "application/octet-stream")},
        )
        assert response.status_code == 422, response.text
        assert response.json()["data"]["error"] == "invalid_input"


def test_validation_outcomes_for_bound_checkpoints(settings):
    configured, split = configure(settings)
    finetune = config_for("BatteryLifeFinetune")
    evaluate = config_for("BatteryLifeEvaluate")
    with TestClient(create_app(configured, start_monitor=False)) as client:
        gateway = stub_gateway(client)
        component_id = model_component(client)
        weights_only = upload(client, component_id, tag=3)
        complete = upload(client, component_id, tag=4, scalers=True)

        required = validate(client, finetune, split, None)
        assert required["execution_supported"] is False
        assert required["limitations"] == ["checkpoint_required"]
        assert required["checkpoint"] is None

        supported = validate(client, finetune, split, weights_only["id"])
        assert supported["execution_supported"] is True
        assert supported["limitations"] == []
        assert supported["checkpoint"] == {
            "id": weights_only["id"],
            "matches": True,
            "differences": [],
            "missing_scalers": [],
        }

        gateway.check_checkpoint = lambda config, path: {
            "matches": False,
            "differences": [{"name": "model.weight", "reason": "shape"}],
        }
        mismatch = validate(client, finetune, split, weights_only["id"])
        assert mismatch["execution_supported"] is False
        assert mismatch["limitations"] == ["checkpoint_model_mismatch"]
        assert mismatch["checkpoint"]["differences"] == [
            {"name": "model.weight", "reason": "shape"}
        ]
        gateway.check_checkpoint = lambda config, path: {"matches": True, "differences": []}

        missing = validate(client, evaluate, split, weights_only["id"])
        assert missing["execution_supported"] is False
        assert "checkpoint_missing_scalers" in missing["limitations"]

        evaluated = validate(client, evaluate, split, complete["id"])
        assert evaluated["execution_supported"] is True
        assert evaluated["limitations"] == []


def test_lpft_uses_the_same_checkpoint_binding_as_finetune(settings):
    configured, split = configure(settings)
    lpft = config_for("LPFT")
    with TestClient(create_app(configured, start_monitor=False)) as client:
        stub_gateway(client)
        component_id = model_component(client)
        bundle = upload(client, component_id, tag=21, scalers=True)

        required = validate(client, lpft, split, None)
        assert required["execution_supported"] is False
        assert required["limitations"] == ["checkpoint_required"]
        assert required["checkpoint"] is None

        supported = validate(client, lpft, split, bundle["id"])
        assert supported["execution_supported"] is True
        assert supported["limitations"] == []
        assert supported["checkpoint"] == {
            "id": bundle["id"],
            "matches": True,
            "differences": [],
            "missing_scalers": [],
        }


def test_delete_is_blocked_while_queued_and_drafts_keep_a_dangling_reference(settings):
    configured, split = configure(settings)
    finetune = config_for("BatteryLifeFinetune")
    with TestClient(create_app(configured, start_monitor=False)) as client:
        stub_gateway(client)
        component_id = model_component(client)
        running = upload(client, component_id, tag=5, scalers=True)
        draft_bundle = upload(client, component_id, tag=6, scalers=True)

        validated = validate(client, finetune, split, running["id"])
        identity = create(client, finetune, split, validated, "queued")
        assert client.post(f"/api/v1/validated-experiments/{identity}/submit").status_code == 202
        blocked = client.delete(f"/api/v1/checkpoints/{running['id']}")
        assert blocked.status_code == 409, blocked.text
        assert blocked.json()["data"]["error"] == "resource_in_use"

        draft_validated = validate(client, finetune, split, draft_bundle["id"])
        draft = create(client, finetune, split, draft_validated, "draft")
        assert client.delete(f"/api/v1/checkpoints/{draft_bundle['id']}").status_code == 200
        stored = client.get(f"/api/v1/validated-experiments/{draft}")
        assert stored.status_code == 200
        assert stored.json()["data"]["checkpoint_id"] == draft_bundle["id"]
        revalidated = validate(client, finetune, split, draft_bundle["id"])
        assert revalidated["execution_supported"] is False
        assert revalidated["limitations"] == ["checkpoint_missing"]
        submit = client.post(f"/api/v1/validated-experiments/{draft}/submit")
        assert submit.status_code == 409, submit.text


def test_uploaded_checkpoint_artifacts_download_and_disappear_with_the_bundle(settings):
    configured, split = configure(settings)
    with TestClient(create_app(configured, start_monitor=False)) as client:
        stub_gateway(client)
        component_id = model_component(client)
        validated = validate(client, config_for("BatteryLifeRun"), split, None)
        experiment_id = create(client, config_for("BatteryLifeRun"), split, validated, "owner")
        bundle = upload(
            client,
            component_id,
            tag=31,
            scalers=True,
            source_experiment_id=experiment_id,
        )

        artifacts = client.get(f"/api/v1/experiments/{experiment_id}/artifacts").json()["data"]
        uploaded = [
            item
            for item in artifacts
            if item["origin"] == "upload" and item["kind"] == "checkpoint"
        ]
        assert {item["name"] for item in uploaded} == {
            "model.safetensors",
            "label_scaler",
            "life_class_scaler",
        }
        weights = next(item for item in uploaded if item["name"] == "model.safetensors")
        assert weights["path"].startswith(f"checkpoints/{bundle['id']}/")

        download = client.get(f"/api/v1/artifacts/{weights['id']}/download")
        assert download.status_code == 200, download.text
        assert download.content == safetensors_blob(31)

        assert client.delete(f"/api/v1/checkpoints/{bundle['id']}").status_code == 200
        assert client.get(f"/api/v1/artifacts/{weights['id']}/download").status_code == 404
        remaining = client.get(f"/api/v1/experiments/{experiment_id}/artifacts").json()["data"]
        assert not [
            item
            for item in remaining
            if item["origin"] == "upload" and item["kind"] == "checkpoint"
        ]


class GpuSampler:
    def __init__(self) -> None:
        self.available = False

    def sample(self):
        return {
            "cpu_percent": 5,
            "memory_total": 100,
            "memory_available": 80,
            "gpus": (
                [
                    {
                        "cuda_index": 0,
                        "uuid": "GPU-test",
                        "total_bytes": 8 * 1024**3,
                        "free_bytes": 4 * 1024**3,
                        "process_pids": [123],
                    }
                ]
                if self.available
                else []
            ),
            "reason": None if self.available else "GPU unavailable",
        }


class CheckpointTrainingStub:
    def __init__(self, storage_root: Path) -> None:
        self.storage_root = storage_root
        self.alive = True
        self.identity = ""
        self.intent = ""
        self.directory: Path | None = None
        self.directory_ref = ""
        self.files = LocalResultFiles(storage_root)

    def start(self, body):
        self.identity = str(body.experiment_id)
        self.intent = str(body.intent_id)
        self.directory = self.storage_root / "experiments" / self.identity / "runs" / "run"
        self.directory.mkdir(parents=True, exist_ok=True)
        self.directory_ref = self.directory.relative_to(self.storage_root).as_posix()
        return self.receipt()

    def receipt(self):
        return {
            "experiment_id": self.identity,
            "intent_id": self.intent,
            "pid": 123,
            "directory": str(self.directory),
            "directory_ref": self.directory_ref,
        }

    def status(self, identity):
        return {
            "receipt": self.receipt(),
            "observation": {
                "identity_matches": True,
                "alive": self.alive,
                "exit_code": None if self.alive else 0,
                "provider_status": "running" if self.alive else "completed",
            },
        }

    def outputs(self, identity):
        assert self.directory is not None
        checkpoint = self.directory / "checkpoint"
        checkpoint.mkdir(exist_ok=True)
        (checkpoint / "model.safetensors").write_bytes(safetensors_blob(11))
        (checkpoint / "label_scaler").write_bytes(b"label")
        (checkpoint / "life_class_scaler").write_bytes(b"life")
        (self.directory / "metrics.jsonl").write_text(
            '{"epoch":1,"test":{"mape":0.5}}\n', encoding="utf-8"
        )
        (self.directory / "best_result.json").write_text(
            json.dumps(
                {
                    "epoch": 1,
                    "test": {"mape": 0.5},
                    "test_predictions": [{"file_name": "c.pkl", "prediction": 9, "target": 10}],
                }
            ),
            encoding="utf-8",
        )
        return {"artifacts": self.files.scan(self.directory_ref, terminal=not self.alive)}

    def stop(self, identity, stage):
        raise AssertionError("stub should not be stopped")


def test_successful_run_registers_a_bundle_and_copies_scalers_on_upload(settings):
    configured, split = configure(settings)
    with TestClient(create_app(configured, start_monitor=False)) as client:
        stub_gateway(client)
        component_id = model_component(client)
        validated = validate(client, TRAIN_CONFIG, split, None)
        identity = create(client, TRAIN_CONFIG, split, validated, "registered")
        assert client.post(f"/api/v1/validated-experiments/{identity}/submit").status_code == 202
        container = client.app.state.container
        sampler = GpuSampler()
        training = CheckpointTrainingStub(configured.data_dir)
        scheduler = build_scheduler(
            container,
            data_dir=configured.data_dir,
            sampler=sampler,
            training=training,
        )
        scheduler.tick()
        sampler.available = True
        scheduler.tick()
        scheduler.tick()
        training.alive = False
        scheduler.tick()
        deadline = time.monotonic() + LIVENESS_TIMEOUT
        while time.monotonic() < deadline:
            experiment = client.get(f"/api/v1/validated-experiments/{identity}").json()["data"]
            if experiment["state"] == "succeeded":
                break
            time.sleep(0.05)
        assert experiment["state"] == "succeeded", experiment

        listing = client.get(
            "/api/v1/checkpoints", params={"source_experiment_id": identity}
        ).json()["data"]
        assert listing["total"] == 1
        bundle = listing["items"][0]
        assert bundle["origin"] == "run"
        assert bundle["model"]["type"] == "CPMLP"
        assert {item["role"] for item in bundle["files"]} == {
            "weights",
            "label_scaler",
            "life_class_scaler",
        }
        for item in bundle["files"]:
            assert (configured.data_dir / "checkpoints" / bundle["id"] / item["name"]).is_file()

        copied = upload(
            client,
            component_id,
            tag=12,
            source_experiment_id=identity,
        )
        assert {item["role"] for item in copied["files"]} == {
            "weights",
            "label_scaler",
            "life_class_scaler",
        }
        source_roles = {item["role"]: item["sha256"] for item in bundle["files"]}
        copied_roles = {item["role"]: item["sha256"] for item in copied["files"]}
        assert copied_roles["label_scaler"] == source_roles["label_scaler"]
        assert copied_roles["life_class_scaler"] == source_roles["life_class_scaler"]


def test_export_never_uses_an_arbitrary_uploaded_scaler(settings):
    configured, _ = configure(settings)
    with TestClient(create_app(configured, start_monitor=False)) as client:
        container = client.app.state.container
        experiment_id = str(uuid4())
        config = json.loads(json.dumps(yaml.safe_load(TRAIN_CONFIG)))
        config_text = json.dumps(config)
        engine = container.database.engine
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
                    name="Export scaler trust",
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
                    config_sha256="0" * 64,
                    split_sha256="0" * 64,
                    config=config,
                    split={"train": [], "val": [], "test": []},
                    split_counts={"train": 0, "val": 0, "test": 0},
                    receipt={},
                    provider_commit="test",
                )
            )
        with Session(engine) as session, session.begin():
            session.add(
                ArtifactRow(
                    experiment_id=experiment_id,
                    origin="upload",
                    kind="checkpoint",
                    name="label_scaler",
                    relative_key="uploads/fake/label_scaler",
                    sha256="a" * 64,
                    size=5,
                    availability="available",
                    is_directory=False,
                )
            )
        with container.database.unit_of_work() as unit:
            artifacts = unit.artifacts.for_experiment(experiment_id)
        assert (
            container.model_exports._scaler_source(artifacts, experiment_id, "label_scaler") is None
        )


def test_evaluate_runs_never_register_an_output_bundle(settings):
    configured, _ = configure(settings)
    with TestClient(create_app(configured, start_monitor=False)) as client:
        container = client.app.state.container
        experiment_id = str(uuid4())
        config = json.loads(json.dumps(yaml.safe_load(config_for("BatteryLifeEvaluate"))))
        config_text = json.dumps(config)
        engine = container.database.engine
        with Session(engine) as session, session.begin():
            session.add(
                DocumentRow(
                    id="evaluate-document",
                    kind="experiment",
                    owner_id=experiment_id,
                    version=1,
                    sha256="0" * 64,
                    storage_key="evaluate-document",
                    payload={},
                )
            )
        with Session(engine) as session, session.begin():
            session.add(
                ExperimentRow(
                    id=experiment_id,
                    name="Evaluated",
                    kind="evaluate",
                    state="succeeded",
                    draft_document_id="evaluate-document",
                )
            )
        with Session(engine) as session, session.begin():
            session.add(
                ValidatedInputRow(
                    experiment_id=experiment_id,
                    version=1,
                    config_text=config_text,
                    split_text="{}",
                    config_sha256="0" * 64,
                    split_sha256="0" * 64,
                    config=config,
                    split={"train": [], "val": [], "test": []},
                    split_counts={"train": 0, "val": 0, "test": 0},
                    receipt={},
                    provider_commit="test",
                    checkpoint_bundle_id="bound-bundle",
                )
            )
        with Session(engine) as session, session.begin():
            for name in ("model.safetensors", "label_scaler", "life_class_scaler"):
                session.add(
                    ArtifactRow(
                        experiment_id=experiment_id,
                        origin="deeplatform_process",
                        kind="checkpoint",
                        name=name,
                        relative_key=f"experiments/{experiment_id}/runs/run/checkpoint/{name}",
                        sha256="a" * 64,
                        size=1,
                        availability="available",
                        is_directory=False,
                    )
                )
        assert container.checkpoints.register_run(experiment_id) is None
        with container.database.unit_of_work() as unit:
            assert unit.checkpoints.for_experiment(experiment_id) is None

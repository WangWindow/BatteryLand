"""Opt-in real GPU acceptance for managed checkpoint binding."""

import os
from copy import deepcopy
from pathlib import Path

import pytest
import yaml

from batteryland.app.config import Settings
from tests.support import register_split
from tests.training.test_real_training import (
    calce_input,
    diagnostics,
    platform,
    process_receipt,
    run_directory,
    validate_and_submit,
    wait_terminal,
)

pytestmark = [pytest.mark.training, pytest.mark.gpu]

DEVICE = os.environ.get("BATTERYLAND_TEST_DEVICE", "cuda:0")


def training_settings(tmp_path, monkeypatch):
    for name in (
        "OMP_NUM_THREADS",
        "MKL_NUM_THREADS",
        "OPENBLAS_NUM_THREADS",
        "NUMEXPR_MAX_THREADS",
    ):
        monkeypatch.setenv(name, "2")
    monkeypatch.setenv("MPLBACKEND", "Agg")
    return Settings(
        data_dir=tmp_path / "runtime",
        source_roots={"battery-life": Path("/data/BatteryLife_Processed")},
        training_python=Settings.from_env().training_python,
        validation_secret="real-local-secret",
        auto_index_catalog=False,
    )


def register_calce(settings):
    _, split = calce_input(settings, DEVICE, epochs=1)
    return register_split(
        settings,
        split["dataset"],
        tuple(name for partition in ("train", "val", "test") for name in split[partition]),
        {partition: tuple(split[partition]) for partition in ("train", "val", "test")},
        root_alias="battery-life",
    )


def submit_bound(client, name, config_text, split, checkpoint_id, bundle_name):
    validation = client.post(
        "/api/v1/training/validation",
        json={
            "config_text": config_text,
            "split_id": split["id"],
            "split_version": split["version"],
            "checkpoint_id": checkpoint_id,
        },
    )
    assert validation.status_code == 200, validation.text
    validated = validation.json()["data"]
    assert validated["valid"]
    assert validated["execution_supported"], validated
    assert validated["limitations"] == [], validated
    created = client.post(
        "/api/v1/validated-experiments",
        json={
            "name": name,
            "config_text": config_text,
            "split_text": validated["split_text"],
            "split_id": split["id"],
            "split_version": split["version"],
            "receipt": validated["receipt"],
            "checkpoint_id": checkpoint_id,
        },
    )
    assert created.status_code == 201, created.text
    identity = created.json()["data"]["id"]
    assert created.json()["data"]["checkpoint_id"] == checkpoint_id
    submitted = client.post(f"/api/v1/validated-experiments/{identity}/submit")
    assert submitted.status_code == 202, submitted.text
    return identity, validated


def bundle_for(client, experiment_id):
    listing = client.get(
        "/api/v1/checkpoints", params={"source_experiment_id": experiment_id}
    ).json()["data"]
    assert listing["total"] == 1, listing
    return listing["items"][0]


def test_real_checkpoint_train_finetune_evaluate(tmp_path, monkeypatch):
    settings = training_settings(tmp_path, monkeypatch)
    registered = register_calce(settings)
    split = registered["split"]
    train_text, _ = calce_input(settings, DEVICE, epochs=1)
    train_document = yaml.safe_load(train_text)

    with platform(settings) as (client, container, scheduler):
        train_id = validate_and_submit(
            client, "checkpoint-train", train_text, split["id"], split["version"]
        )
        finished = wait_terminal(client, container, scheduler, train_id, timeout=300)
        assert finished["state"] == "succeeded", diagnostics(container, train_id)
        bundle = bundle_for(client, train_id)
        assert bundle["origin"] == "run"
        assert bundle["model"]["type"] == "CPMLP"
        assert {item["role"] for item in bundle["files"]} == {
            "weights",
            "label_scaler",
            "life_class_scaler",
        }
        bundle_hashes = {item["role"]: item["sha256"] for item in bundle["files"]}

        finetune = deepcopy(train_document)
        finetune["task"]["type"] = "BatteryLifeFinetune"
        finetune["mate"]["epochs"] = 1
        finetune["mate"]["lr"] = 1.0e-4
        finetune_text = yaml.safe_dump(finetune, allow_unicode=True, sort_keys=False)
        finetune_id, _ = submit_bound(
            client,
            "checkpoint-finetune",
            finetune_text,
            split,
            bundle["id"],
            "finetune",
        )
        finished = wait_terminal(client, container, scheduler, finetune_id, timeout=300)
        assert finished["state"] == "succeeded", diagnostics(container, finetune_id)
        receipt = process_receipt(container, finetune_id)
        assert receipt is not None
        assert receipt["checkpoint"]["bundle_id"] == bundle["id"]
        materialized = {item["role"]: item["sha256"] for item in receipt["checkpoint"]["files"]}
        assert materialized["weights"] == bundle_hashes["weights"]
        assert materialized["label_scaler"] == bundle_hashes["label_scaler"]
        assert materialized["life_class_scaler"] == bundle_hashes["life_class_scaler"]
        pretrain = run_directory(container, finetune_id) / "pretrain"
        for name in ("model.safetensors", "label_scaler", "life_class_scaler"):
            assert (pretrain / name).is_file()
        assert bundle_for(client, finetune_id)["files"]

        evaluate = deepcopy(train_document)
        evaluate["task"]["type"] = "BatteryLifeEvaluate"
        evaluate_text = yaml.safe_dump(evaluate, allow_unicode=True, sort_keys=False)
        evaluate_id, _ = submit_bound(
            client,
            "checkpoint-evaluate",
            evaluate_text,
            split,
            bundle["id"],
            "evaluate",
        )
        finished = wait_terminal(client, container, scheduler, evaluate_id, timeout=300)
        assert finished["state"] == "succeeded", diagnostics(container, evaluate_id)
        result = client.get(f"/api/v1/experiments/{evaluate_id}/results").json()["data"]
        assert result["available"], result
        assert result["metrics"]
        bound = client.get(f"/api/v1/checkpoints/{bundle['id']}").json()["data"]
        assert any(item["id"] == evaluate_id for item in bound["experiments"])
        listing = client.get(
            "/api/v1/checkpoints", params={"source_experiment_id": evaluate_id}
        ).json()["data"]
        assert listing["total"] == 0, listing

        mismatch = deepcopy(finetune)
        mismatch["model"]["params"]["d_model"] = 256
        mismatch_text = yaml.safe_dump(mismatch, allow_unicode=True, sort_keys=False)
        response = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": mismatch_text,
                "split_id": split["id"],
                "split_version": split["version"],
                "checkpoint_id": bundle["id"],
            },
        )
        assert response.status_code == 200, response.text
        value = response.json()["data"]
        assert value["execution_supported"] is False
        assert "checkpoint_model_mismatch" in value["limitations"]
        assert value["checkpoint"]["differences"]

        components = client.get("/api/v1/components").json()["data"]
        other = next(
            item for item in components if item["scope"] == "model" and item["type"] != "cpmlp"
        )
        weights = (
            settings.data_dir / "checkpoints" / bundle["id"] / "model.safetensors"
        ).read_bytes()
        uploaded = client.post(
            "/api/v1/checkpoints",
            data={"component_id": other["id"], "name": "weights without scalers"},
            files={
                "file": (
                    "weights.safetensors",
                    weights,
                    "application/octet-stream",
                )
            },
        )
        assert uploaded.status_code == 201, uploaded.text
        without_scalers = uploaded.json()["data"]
        response = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": evaluate_text,
                "split_id": split["id"],
                "split_version": split["version"],
                "checkpoint_id": without_scalers["id"],
            },
        )
        assert response.status_code == 200, response.text
        value = response.json()["data"]
        assert value["execution_supported"] is False
        assert "checkpoint_missing_scalers" in value["limitations"]

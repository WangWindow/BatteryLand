"""Opt-in real GPU acceptance for every checkpoint-bound transfer-learning variant.

One shared one-epoch CALCE training run produces the pretrain bundle; LPFT,
knowledge distillation and L2SP each start from it through the real validation,
submission, scheduler and result-collection paths.  The last test uploads the
same weights as a PyTorch ``.pth`` state dict through the weights-page upload
route and fine-tunes a model bound to that bundle.
"""

from __future__ import annotations

import os
import subprocess
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
import yaml

from batteryland.app.config import Settings
from tests.training.test_real_checkpoint_flow import (
    bundle_for,
    register_calce,
    submit_bound,
    training_settings,
)
from tests.training.test_real_training import (
    calce_input,
    platform,
    process_receipt,
    run_directory,
    validate_and_submit,
    wait_terminal,
)

pytestmark = [pytest.mark.training, pytest.mark.gpu]

DEVICE = os.environ.get("BATTERYLAND_TEST_DEVICE", "cuda:0")


@dataclass(frozen=True)
class TransferSession:
    settings: Settings
    client: Any
    container: Any
    scheduler: Any
    split: dict[str, Any]
    train_document: dict[str, Any]
    pretrain: dict[str, Any]


def _dump(document: dict[str, Any]) -> str:
    return yaml.safe_dump(document, allow_unicode=True, sort_keys=False)


def _failure_detail(container: Any, identity: str, config_text: str) -> str:
    """The run config and the tail of console.log, for a failed acceptance."""
    parts = ["Submitted config:\n" + config_text]
    receipt = process_receipt(container, identity)
    if receipt is None:
        parts.append("Training process receipt has not been written")
        return "\n\n".join(parts)
    directory = Path(receipt["directory"])
    run_config = directory / "config.yaml"
    if run_config.is_file():
        parts.append("Run config:\n" + run_config.read_text(errors="replace"))
    console = directory / "console.log"
    if console.is_file():
        parts.append("console.log tail:\n" + console.read_text(errors="replace")[-8000:])
    return "\n\n".join(parts)


def _finetune_document(session: TransferSession) -> dict[str, Any]:
    document = deepcopy(session.train_document)
    document["task"] = {"type": "BatteryLifeFinetune"}
    document["mate"]["epochs"] = 1
    document["mate"]["lr"] = 1.0e-4
    return document


def _run_variant(
    session: TransferSession,
    name: str,
    document: dict[str, Any],
    *,
    checkpoint_id: str | None = None,
) -> tuple[str, dict[str, Any], dict[str, Any], Path]:
    """Submit, wait, and assert one variant produced metrics and a new bundle."""
    config_text = _dump(document)
    bound = checkpoint_id or session.pretrain["id"]
    identity, validated = submit_bound(
        session.client, name, config_text, session.split, bound, name
    )
    assert validated["limitations"] == [], validated
    checkpoint = validated["checkpoint"]
    assert checkpoint["id"] == bound, checkpoint
    assert checkpoint["matches"] is True, checkpoint
    finished = wait_terminal(session.client, session.container, session.scheduler, identity, 300)
    assert finished["state"] == "succeeded", _failure_detail(
        session.container, identity, config_text
    )
    result = session.client.get(f"/api/v1/experiments/{identity}/results").json()["data"]
    assert result["available"], _failure_detail(session.container, identity, config_text)
    assert result["metrics"], result
    bundle = bundle_for(session.client, identity)
    assert bundle["files"], bundle
    receipt = process_receipt(session.container, identity)
    assert receipt is not None
    assert receipt["checkpoint"]["bundle_id"] == bound
    return identity, bundle, result, Path(receipt["directory"])


@pytest.fixture(scope="module")
def transfer(tmp_path_factory: pytest.TempPathFactory) -> Any:
    """One pretrain run shared by every variant to keep GPU time down."""
    patcher = pytest.MonkeyPatch()
    try:
        settings = training_settings(tmp_path_factory.mktemp("transfer"), patcher)
        split = register_calce(settings)["split"]
        train_text, _ = calce_input(settings, DEVICE, epochs=1)
        train_document = yaml.safe_load(train_text)
        with platform(settings) as (client, container, scheduler):
            identity = validate_and_submit(
                client, "transfer-pretrain", train_text, split["id"], split["version"]
            )
            finished = wait_terminal(client, container, scheduler, identity, 300)
            assert finished["state"] == "succeeded", _failure_detail(
                container, identity, train_text
            )
            yield TransferSession(
                settings=settings,
                client=client,
                container=container,
                scheduler=scheduler,
                split=split,
                train_document=train_document,
                pretrain=bundle_for(client, identity),
            )
    finally:
        patcher.undo()


def test_lpft_linear_probe_then_finetune(transfer: TransferSession) -> None:
    document = _finetune_document(transfer)
    document["task"] = {"type": "LPFT", "params": {"lp_epochs": 1, "ft_epochs": 1}}
    # The six named components LPFT reads: one pair per stage.
    document["optimizers"] = [
        {
            "type": "adamBuilder",
            "name": "optimizer_LP",
            "params": {
                "model": "@model",
                "lr": 1.0e-3,
                "used_parameters": ["head_output"],
            },
        },
        {
            "type": "adamBuilder",
            "name": "optimizer_FT",
            "params": {"model": "@model", "lr": "@lr", "used_parameters": "ALL"},
        },
    ]
    document["schedulers"] = [
        {
            "type": "oneCycleLRBuilder",
            "name": "scheduler_LP",
            "params": {"train_epochs": 1, "max_lr": 1.0e-3},
        },
        {
            "type": "oneCycleLRBuilder",
            "name": "scheduler_FT",
            "params": {"train_epochs": 1, "max_lr": "@lr"},
        },
    ]
    document["loss"] = {"type": "mse"}
    early_stop = {
        "enable": True,
        "patience": 5,
        "least_epoch": 1,
        "monitor": "mape",
        "which_is_better": "less",
    }
    document["others"] = [
        {"type": "earlystop", "name": "early_stop_LP", "params": dict(early_stop)},
        {"type": "earlystop", "name": "early_stop_FT", "params": dict(early_stop)},
    ]

    _, bundle, _, directory = _run_variant(transfer, "transfer-lpft", document)
    console = (directory / "console.log").read_text(errors="replace")
    assert "LP Training started" in console
    assert "FT Training started" in console
    assert bundle["model"]["type"] == "CPMLP"
    assert (directory / "checkpoint" / "model.safetensors").is_file()


def test_knowledge_distillation_teacher_hook_and_loss(transfer: TransferSession) -> None:
    document = _finetune_document(transfer)
    document["hook"] = [
        {
            "type": "teacher_capture",
            "name": "teacher_capture",
            "params": {
                "model": "@model",
                "pretrain_path": "@pretrain_path",
                "feature_layers": ["inter_MLP"],
            },
        }
    ]
    document["loss"] = {
        "type": "KDRegularization",
        "params": {
            "teacher_capture": "@teacher_capture",
            "model": "@model",
            "lambda_kd": 0.1,
        },
    }

    identity, bundle, _, directory = _run_variant(transfer, "transfer-knowledge", document)
    run_config = yaml.safe_load((directory / "config.yaml").read_text())
    assert run_config["loss"]["type"] == "KDRegularization"
    assert run_config["hook"][0]["type"] == "teacher_capture"
    assert run_config["mate"]["pretrain_path"].endswith("/inputs/pretrain")
    assert bundle["source_experiment_id"] == identity


def test_l2sp_loss_starts_from_pretrain_weights(transfer: TransferSession) -> None:
    document = _finetune_document(transfer)
    document["loss"] = {
        "type": "L2SP",
        "params": {
            "pretrain_path": "@pretrain_path",
            "model": "@model",
            "lambda_sp": 0.1,
        },
    }

    identity, bundle, _, directory = _run_variant(transfer, "transfer-l2sp", document)
    run_config = yaml.safe_load((directory / "config.yaml").read_text())
    assert run_config["loss"]["type"] == "L2SP"
    assert run_config["mate"]["pretrain_path"].endswith("/inputs/pretrain")
    assert bundle["source_experiment_id"] == identity


def test_pth_upload_bundle_finetunes_end_to_end(transfer: TransferSession) -> None:
    """A weights-page .pth upload must materialize and train, not only load."""
    weights = (
        transfer.settings.data_dir / "checkpoints" / transfer.pretrain["id"] / "model.safetensors"
    )
    assert weights.is_file(), weights
    pth = transfer.settings.data_dir / "uploads" / "pretrain.pth"
    pth.parent.mkdir(parents=True, exist_ok=True)
    script = (
        "import sys\n"
        "import torch\n"
        "from safetensors.torch import load_file\n"
        "state = load_file(sys.argv[1], device='cpu')\n"
        "torch.save({'state_dict': state}, sys.argv[2])\n"
    )
    written = subprocess.run(
        [str(transfer.settings.training_python), "-c", script, str(weights), str(pth)],
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert written.returncode == 0, written.stderr[-8000:]
    assert pth.stat().st_size > 0

    components = transfer.client.get("/api/v1/components").json()["data"]
    component = next(
        item
        for item in components
        if item["scope"] == "model" and item["type"].casefold() == "cpmlp"
    )
    source_experiment_id = transfer.pretrain["source_experiment_id"]
    assert source_experiment_id, transfer.pretrain
    uploaded = transfer.client.post(
        "/api/v1/checkpoints",
        data={
            "component_id": component["id"],
            "name": "pretrain pth upload",
            "source_experiment_id": source_experiment_id,
        },
        files={
            "file": ("pretrain.pth", pth.read_bytes(), "application/octet-stream"),
        },
    )
    assert uploaded.status_code == 201, uploaded.text
    uploaded_bundle = uploaded.json()["data"]
    roles = {item["role"]: item["name"] for item in uploaded_bundle["files"]}
    assert roles["weights"] == "model.pth", roles
    assert roles.get("label_scaler") == "label_scaler", roles
    assert roles.get("life_class_scaler") == "life_class_scaler", roles

    identity, bundle, _, directory = _run_variant(
        transfer,
        "transfer-pth-finetune",
        _finetune_document(transfer),
        checkpoint_id=uploaded_bundle["id"],
    )
    assert bundle["source_experiment_id"] == identity
    materialized = run_directory(transfer.container, identity) / "pretrain" / "model.safetensors"
    assert materialized.is_file(), sorted(path.name for path in directory.rglob("*"))

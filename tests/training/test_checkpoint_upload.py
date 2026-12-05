"""PyTorch weights are validated by the training interpreter, never in-process."""

import subprocess

import pytest
from fastapi.testclient import TestClient

from batteryland.api.app import create_app

pytestmark = pytest.mark.training


def component_id(client: TestClient) -> str:
    catalog = client.get("/api/v1/components").json()["data"]
    return next(
        item["id"] for item in catalog if item["scope"] == "model" and item["type"] == "cpmlp"
    )


def test_pth_upload_loads_with_weights_only_in_the_training_environment(settings, tmp_path):
    check = subprocess.run(
        [str(settings.training_python), "-c", "import torch"],
        capture_output=True,
        timeout=120,
    )
    if check.returncode != 0:
        pytest.skip("Training environment is unavailable")
    weights = tmp_path / "weights.pth"
    subprocess.run(
        [
            str(settings.training_python),
            "-c",
            "import sys, torch; torch.save({'state_dict': {'w': torch.zeros(2)}}, sys.argv[1])",
            str(weights),
        ],
        check=True,
        capture_output=True,
        timeout=120,
    )
    with TestClient(create_app(settings, start_monitor=False)) as client:
        identity = component_id(client)
        response = client.post(
            "/api/v1/checkpoints",
            data={"component_id": identity},
            files={"file": ("weights.pth", weights.read_bytes(), "application/octet-stream")},
        )
        assert response.status_code == 201, response.text
        bundle = response.json()["data"]
        assert bundle["files"][0]["name"] == "model.pth"

        invalid = client.post(
            "/api/v1/checkpoints",
            data={"component_id": identity},
            files={"file": ("broken.pth", b"not-torch", "application/octet-stream")},
        )
        assert invalid.status_code == 422, invalid.text
        assert invalid.json()["data"]["error"] == "invalid_input"


def test_pth_bundle_materializes_to_safetensors(settings, tmp_path):
    check = subprocess.run(
        [str(settings.training_python), "-c", "import torch, safetensors"],
        capture_output=True,
        timeout=120,
    )
    if check.returncode != 0:
        pytest.skip("Training environment is unavailable")
    params = {
        "d_ff": 16,
        "d_model": 8,
        "charge_discharge_length": 4,
        "early_cycle_threshold": 3,
        "dropout": 0,
        "e_layers": 1,
        "d_layers": 1,
    }
    weights = tmp_path / "weights.pth"
    script = f"""
import sys
import torch
sys.path.insert(0, sys.argv[1])
from core.register.autodiscover import autodiscover_components
autodiscover_components(("components",))
from core.register.registryhub import R
model = R.model.get("CPMLP")(**{params!r})
torch.save({{"state_dict": model.state_dict()}}, sys.argv[2])
"""
    subprocess.run(
        [str(settings.training_python), "-c", script, str(settings.provider_root), str(weights)],
        check=True,
        capture_output=True,
        timeout=120,
    )
    with TestClient(create_app(settings, start_monitor=False)) as client:
        container = client.app.state.container
        response = client.post(
            "/api/v1/checkpoints",
            data={"component_id": component_id(client)},
            files={"file": ("weights.pth", weights.read_bytes(), "application/octet-stream")},
        )
        assert response.status_code == 201, response.text
        bundle = response.json()["data"]
        target = tmp_path / "pretrain"
        info = container.checkpoints.materialize(bundle["id"], target)
        assert (target / "model.safetensors").is_file()
        assert info["files"][0]["role"] == "weights"
        result = container.training_runs.gateway.check_checkpoint(
            {"mate": {"device": "cpu"}, "model": {"type": "CPMLP", "params": params}},
            target / "model.safetensors",
        )
        assert result["matches"] is True, result

import hashlib
import json
import subprocess
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy.orm import Session

from batteryland.db.models import (
    ArtifactRow,
    DocumentRow,
    ExperimentRow,
    ValidatedInputRow,
)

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


def _insert_experiment(client, settings, root: Path, experiment_id: str) -> None:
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
        for name, path in (("model.safetensors", weights), ("label_scaler", scaler)):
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

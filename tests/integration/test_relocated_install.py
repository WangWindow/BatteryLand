"""A relocated checkout serves real data without /data, a GPU or the training env."""

import subprocess
import time
from pathlib import Path

from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.config import Settings
from batteryland.experiments.training.gateway import PROVIDER_COMMIT
from tests.analysis_support import write_battery_cell

REPO_ROOT = Path(__file__).resolve().parents[2]


def clone_provider(tmp_path: Path) -> Path:
    destination = tmp_path / "relocated-provider"
    subprocess.run(
        ["git", "clone", "--local", str(REPO_ROOT / "src/deeplatform"), str(destination)],
        check=True,
        capture_output=True,
        text=True,
    )
    subprocess.run(
        ["git", "-C", str(destination), "checkout", "--quiet", PROVIDER_COMMIT],
        check=True,
        capture_output=True,
        text=True,
    )
    return destination


def wait_for_job(client: TestClient, job_id: str, timeout: float = 60.0) -> dict:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        jobs = client.get("/api/v1/scheduler/jobs").json()["data"]
        job = next((item for item in jobs if item["id"] == job_id), None)
        if job is not None and job["state"] in {"succeeded", "failed", "cancelled"}:
            return job
        time.sleep(0.1)
    raise AssertionError(f"Analysis index job {job_id} did not finish")


def wait_for_nodes(client: TestClient, timeout: float = 30.0) -> list[dict]:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        nodes = client.get("/api/v1/scheduler/resources").json()["data"]
        if nodes:
            return nodes
        time.sleep(0.1)
    raise AssertionError("The scheduler never reported its resources")


def test_relocated_install_indexes_data_and_reports_honest_gaps(
    tmp_path: Path, monkeypatch
) -> None:
    provider = clone_provider(tmp_path)
    dataset = tmp_path / "relocated-data"  # deliberately not BatteryLife_Processed
    write_battery_cell(dataset / "MICH" / "a.pkl")
    write_battery_cell(dataset / "CALB" / "b.pkl")
    data_dir = tmp_path / "state"
    missing_python = tmp_path / "stub-training" / "bin" / "python"
    env_file = tmp_path / "absent.env"

    environment = {
        "BATTERYLAND_ENV_FILE": str(env_file),
        "BATTERYLAND_DATA_DIR": str(data_dir),
        "BATTERYLAND_DATASET_ROOTS": str(dataset),
        "BATTERYLAND_PROVIDER_ROOT": str(provider),
        "BATTERYLAND_TRAINING_PYTHON": str(missing_python),
        "BATTERYLAND_AUTO_INDEX_CATALOG": "0",
        "BATTERYLAND_BACKEND_PORT": "18000",
        "BATTERYLAND_UI_PORT": "15173",
    }
    for key, value in environment.items():
        monkeypatch.setenv(key, value)

    # A data-only host has no NVIDIA management library available.
    from batteryland.experiments.scheduler import resources

    monkeypatch.setattr(resources, "pynvml", None)

    settings = Settings.from_env()
    assert any(str(missing_python) in problem for problem in settings.problems())

    with TestClient(create_app(settings, start_monitor=True)) as client:
        assert client.get("/health").status_code == 200

        container = client.app.state.container
        container.catalog_indexer.index()

        sources = client.get("/api/v1/data-sources").json()["data"]["items"]
        assert any(item["root_alias"] == "relocated-data" for item in sources)
        assert sum(item["battery_count"] for item in sources) == 2
        batteries = client.get("/api/v1/batteries").json()["data"]["items"]
        assert {item["file_name"] for item in batteries} == {"a.pkl", "b.pkl"}

        job = client.post("/api/v1/jobs/analysis-index", json={"force": True}).json()["data"]
        finished = wait_for_job(client, job["id"])
        assert finished["state"] == "succeeded", finished

        components = client.get("/api/v1/components")
        assert components.status_code == 200
        assert components.json()["data"], "static components should remain available"
        schema = client.get("/api/v1/components/model/cpmlp/schema")
        assert schema.status_code == 503
        assert schema.json()["data"]["error"] == "provider_unavailable"

        nodes = wait_for_nodes(client)
        resources = nodes[0]["resources"]
        assert resources["gpus"] == []
        assert resources["reason"] and "pynvml" in resources["reason"]

        # The index job must have analyzed both batteries, not skipped them.
        status = container.battery_analysis.index_status()
        assert status["analyzed"] == 2
        assert status["failed"] == 0

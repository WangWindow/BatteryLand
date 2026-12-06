"""Scheduler admission: concurrent GPUs, pinned waiting and persisted index jobs."""

import time
from dataclasses import replace
from pathlib import Path

from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.experiments.results.storage import LocalResultFiles
from batteryland.experiments.scheduler.factory import build_scheduler as build_local_scheduler
from batteryland.providers.deeplatform.gateway import PROVIDER_COMMIT
from tests.support import register_split

GIB = 1024**3
CONFIG_AUTO = """mate:
  seed: 7
  device: auto
  experiment: demo
datafactory:
  type: BatteryLifeDatasetFactory
  params:
    dataset: demo
"""
CONFIG_CUDA0 = CONFIG_AUTO.replace("device: auto", "device: cuda:0")


class MultiGpuSampler:
    def __init__(self, count: int = 2, free: int = 4 * GIB) -> None:
        self.count = count
        self.free = free

    def sample(self):
        return {
            "cpu_percent": 5,
            "memory_total": 100,
            "memory_available": 80,
            "gpus": [
                {
                    "cuda_index": index,
                    "uuid": f"GPU-{index}",
                    "total_bytes": self.free * 2,
                    "free_bytes": self.free,
                    "process_pids": [],
                }
                for index in range(self.count)
            ],
            "reason": None,
        }


class MultiTrainingStub:
    def __init__(self, storage_root: Path) -> None:
        self.storage_root = storage_root
        self.starts: list[tuple[str, str]] = []
        self.alive: dict[str, bool] = {}
        self.intents: dict[str, str] = {}
        self.directories: dict[str, Path] = {}
        self.files = LocalResultFiles(storage_root)

    def start(self, body):
        identity = str(body.experiment_id)
        self.starts.append((identity, body.resolved_device))
        self.alive[identity] = True
        self.intents[identity] = str(body.intent_id)
        directory = self.storage_root / "experiments" / identity / "runs" / "run"
        directory.mkdir(parents=True, exist_ok=True)
        self.directories[identity] = directory
        return self.receipt(identity)

    def receipt(self, identity: str):
        directory = self.directories[identity]
        return {
            "experiment_id": identity,
            "intent_id": self.intents[identity],
            "pid": 1000 + len(self.starts),
            "directory": str(directory),
            "directory_ref": directory.relative_to(self.storage_root).as_posix(),
        }

    def status(self, identity):
        return {
            "receipt": self.receipt(identity),
            "observation": {
                "identity_matches": True,
                "alive": self.alive[identity],
                "exit_code": None if self.alive[identity] else 0,
                "provider_status": "running" if self.alive[identity] else "completed",
            },
        }

    def outputs(self, identity):
        return {"artifacts": []}


class AnalysisStub:
    def __init__(self) -> None:
        self.enqueued: list[list[str] | None] = []
        self.paused = False

    def enqueue_index(self, source_ids=None, *, force=False, job_id=None) -> dict:
        self.enqueued.append(source_ids)
        self.force = force
        return self.index_status()

    def resume(self) -> dict:
        self.paused = False
        return self.index_status()

    def pause(self) -> dict:
        self.paused = True
        return self.index_status()

    def cancel_index(self) -> dict:
        return self.index_status()

    def index_status(self) -> dict:
        return {
            "state": "running",
            "queued": 1,
            "active": 1,
            "active_files": [],
            "workers": 1,
            "total": 2,
            "analyzed": 0,
            "failed": 0,
            "pending": 2,
            "current": None,
            "error": None,
            "job": {"total": 2, "done": 1, "up_to_date": 0},
        }


def configure(client: TestClient) -> None:
    gateway = client.app.state.container.training_runs.gateway
    gateway.identity = lambda: PROVIDER_COMMIT
    gateway.validate_structure = lambda config: {"valid": True, "components": []}


def submit(client: TestClient, registered: dict, config: str, name: str) -> str:
    reference = {
        "split_id": registered["split"]["id"],
        "split_version": registered["split"]["version"],
    }
    validation = client.post(
        "/api/v1/training/validation", json={"config_text": config, **reference}
    )
    assert validation.status_code == 200, validation.text
    validated = validation.json()["data"]
    created = client.post(
        "/api/v1/validated-experiments",
        json={
            "name": name,
            "config_text": config,
            "split_text": validated["split_text"],
            **reference,
            "receipt": validated["receipt"],
        },
    )
    assert created.status_code == 201, created.text
    identity = created.json()["data"]["id"]
    assert client.post(f"/api/v1/validated-experiments/{identity}/submit").status_code == 202
    return identity


def scheduler_fixture(
    client: TestClient,
    data_dir: Path,
    sampler,
    *,
    analysis=None,
    max_jobs_per_gpu: int = 1,
) -> tuple[object, MultiTrainingStub]:
    container = client.app.state.container
    training = MultiTrainingStub(data_dir)
    scheduler = build_local_scheduler(
        container,
        data_dir=data_dir,
        sampler=sampler,
        training=training,
        analysis=analysis,
        max_jobs_per_gpu=max_jobs_per_gpu,
    )
    return scheduler, training


def state(client: TestClient, identity: str) -> str:
    return client.get(f"/api/v1/validated-experiments/{identity}").json()["data"]["state"]


def update_job(container, identity: str, state: str, **fields) -> None:
    from batteryland.db.models import SchedulerJobRow

    with container.database.unit_of_work() as unit:
        row = unit.session.get(SchedulerJobRow, identity)
        assert row is not None
        row.state = state
        for key, value in fields.items():
            setattr(row, key, value)
        unit.session.flush()


def setup(settings):
    configured = replace(settings, validation_secret="local-secret", auto_index_catalog=False)
    registered = register_split(
        configured,
        "demo",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )
    return configured, registered


def test_two_experiments_start_concurrently_on_two_gpus(settings):
    configured, registered = setup(settings)
    with TestClient(create_app(configured)) as client:
        configure(client)
        first = submit(client, registered, CONFIG_AUTO, "first")
        second = submit(client, registered, CONFIG_AUTO, "second")
        scheduler, training = scheduler_fixture(client, configured.data_dir, MultiGpuSampler(2))
        scheduler.tick()
        assert dict(training.starts) == {first: "cuda:0", second: "cuda:1"}
        assert state(client, first) == "running"
        assert state(client, second) == "running"
        nodes = client.get("/api/v1/scheduler/resources").json()["data"]
        gpus = nodes[0]["resources"]["gpus"]
        assert all(gpu["slots_total"] == 1 for gpu in gpus)
        assert [gpu["slots_used"] for gpu in gpus] == [1, 1]


def test_a_job_pinned_to_a_busy_gpu_waits_while_auto_proceeds(settings):
    configured, registered = setup(settings)
    with TestClient(create_app(configured)) as client:
        configure(client)
        first = submit(client, registered, CONFIG_CUDA0, "pinned-first")
        scheduler, training = scheduler_fixture(client, configured.data_dir, MultiGpuSampler(2))
        scheduler.tick()
        assert dict(training.starts) == {first: "cuda:0"}

        waiting = submit(client, registered, CONFIG_CUDA0, "pinned-second")
        automatic = submit(client, registered, CONFIG_AUTO, "auto-second")
        scheduler.tick()

        assert dict(training.starts) == {
            first: "cuda:0",
            automatic: "cuda:1",
        }
        assert state(client, waiting) == "queued"
        assert state(client, automatic) == "running"


def test_the_per_gpu_slot_limit_holds(settings):
    configured, registered = setup(settings)
    with TestClient(create_app(configured)) as client:
        configure(client)
        identities = [submit(client, registered, CONFIG_AUTO, f"job-{index}") for index in range(3)]
        scheduler, training = scheduler_fixture(
            client,
            configured.data_dir,
            MultiGpuSampler(1),
            max_jobs_per_gpu=2,
        )
        scheduler.tick()

        started = {identity for identity, _ in training.starts}
        assert started == {identities[0], identities[1]}
        assert state(client, identities[2]) == "queued"


def test_an_index_job_is_admitted_alongside_a_training_job(settings):
    configured, registered = setup(settings)
    with TestClient(create_app(configured)) as client:
        configure(client)
        train_job = submit(client, registered, CONFIG_AUTO, "train")
        created = client.post("/api/v1/jobs/analysis-index", json={})
        assert created.status_code == 202
        assert created.json()["data"]["state"] == "queued"
        analysis = AnalysisStub()
        scheduler, training = scheduler_fixture(
            client, configured.data_dir, MultiGpuSampler(2), analysis=analysis
        )
        scheduler.tick()

        assert analysis.enqueued == [None]
        assert [identity for identity, _ in training.starts] == [train_job]
        listed = client.get("/api/v1/scheduler/jobs").json()["data"]
        assert {item["kind"] for item in listed} == {"train", "analysis_index"}
        index_job = next(item for item in listed if item["kind"] == "analysis_index")
        assert index_job["state"] == "running"
        assert index_job["force"] is False
        assert index_job["name"] == "建立分析索引"
        assert {"job_total", "job_done"} <= set(index_job["progress"])
        persisted = client.app.state.container.scheduler.job(index_job["id"])
        assert persisted.progress is not None
        assert persisted.progress.job_total == 2
        assert persisted.progress.job_done == 1


def test_starting_the_same_index_job_twice_returns_the_live_job(settings):
    configured, _ = setup(settings)
    with TestClient(create_app(configured)) as client:
        first = client.post("/api/v1/jobs/analysis-index", json={})
        second = client.post("/api/v1/jobs/analysis-index", json={})
        assert first.status_code == 202
        assert second.status_code == 202
        assert first.json()["data"]["id"] == second.json()["data"]["id"]


def test_index_job_pause_resume_and_cancel(settings):
    configured, _ = setup(settings)
    with TestClient(create_app(configured)) as client:
        job = client.post("/api/v1/jobs/analysis-index", json={}).json()["data"]
        paused = client.post(f"/api/v1/jobs/analysis-index/{job['id']}/pause")
        assert paused.status_code == 200
        assert paused.json()["data"]["state"] == "paused"

        resumed = client.post(f"/api/v1/jobs/analysis-index/{job['id']}/resume")
        assert resumed.status_code == 200
        assert resumed.json()["data"]["state"] == "queued"

        cancelled = client.post(f"/api/v1/jobs/analysis-index/{job['id']}/cancel")
        assert cancelled.status_code == 200
        assert cancelled.json()["data"]["state"] == "cancelled"
        assert cancelled.json()["data"]["finished_at"] is not None


def test_startup_sweep_pauses_a_stale_running_job(settings):
    configured = replace(settings, auto_index_catalog=False)
    with TestClient(create_app(configured)) as client:
        container = client.app.state.container
        job = client.post("/api/v1/jobs/analysis-index", json={}).json()["data"]
        update_job(container, job["id"], "running", started_at="2026-01-01")
        source = container.resources.create_source("demo", "demo")
        container.resources.import_batteries(
            source["id"], [{"file_name": "a.pkl", "relative_key": "a.pkl"}]
        )
        battery = container.resources.list_batteries({"source_id": source["id"]}, 1, 10)["items"][0]
        with container.database.unit_of_work() as unit:
            unit.analysis.save_status(
                battery["id"], content_sha256=None, file_stamp=None, state="running"
            )

    with TestClient(create_app(configured)) as client:
        jobs = client.get("/api/v1/scheduler/jobs").json()["data"]
        paused = next(item for item in jobs if item["kind"] == "analysis_index")
        assert paused["state"] == "paused"
        assert "restart" in (paused["error"] or "").lower()
        with client.app.state.container.database.unit_of_work() as unit:
            assert unit.analysis.status(battery["id"])["state"] == "queued"


def test_a_forced_job_is_named_rebuild_and_keeps_its_flag_after_a_restart(settings):
    configured = replace(settings, auto_index_catalog=False)
    with TestClient(create_app(configured)) as client:
        created = client.post("/api/v1/jobs/analysis-index", json={"force": True})
        assert created.status_code == 202
        job = created.json()["data"]
        assert job["force"] is True
        assert job["name"] == "重建分析索引"
        container = client.app.state.container
        update_job(container, job["id"], "running", started_at="2026-01-01")

    with TestClient(create_app(configured)) as client:
        jobs = client.get("/api/v1/scheduler/jobs").json()["data"]
        paused = next(item for item in jobs if item["id"] == job["id"])
        assert paused["state"] == "paused"
        assert paused["force"] is True
        assert paused["name"] == "重建分析索引"


def test_the_scheduler_stays_idle_without_the_monitor(settings):
    configured = replace(settings, auto_index_catalog=False)
    with TestClient(create_app(configured)) as client:
        assert client.app.state.scheduler is None
        job = client.post("/api/v1/jobs/analysis-index", json={}).json()["data"]
        time.sleep(0.1)
        listed = client.get("/api/v1/scheduler/jobs").json()["data"]
        current = next(item for item in listed if item["id"] == job["id"])
        assert current["state"] == "queued"

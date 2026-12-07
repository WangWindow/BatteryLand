"""Real routes and scheduler: one shared workspace per split, legacy paths stay valid.

The provider is the real DeepPlatform execution coordinator; only validation
warm-up, the control-process prepare response and the spawned training process
are replaced with in-process fakes, so no training environment or GPU is needed.
"""

from __future__ import annotations

import hashlib
import time
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
import yaml
from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.config import Settings
from batteryland.experiments.scheduler.factory import build_scheduler
from tests.support import register_split
from tests.waits import LIVENESS_TIMEOUT

COMPONENTS = [
    {
        "scope": "datafactory",
        "type": "batterylifedatasetfactory",
        "source_hash": "shared-workspace-test",
    }
]


@pytest.fixture(autouse=True)
def unfreeze_temporary_workspaces(tmp_path: Path):
    yield
    for path in sorted(tmp_path.rglob("*"), reverse=True):
        if path.is_dir() and not path.is_symlink():
            path.chmod(0o755)


CONFIG = """mate:
  seed: 7
  device: auto
  experiment: shared-workspace
datafactory:
  type: BatteryLifeDatasetFactory
  params:
    dataset: demo
"""


class GpuSampler:
    def sample(self) -> dict:
        return {
            "cpu_percent": 1,
            "memory_total": 100,
            "memory_available": 80,
            "gpus": [
                {
                    "cuda_index": 0,
                    "uuid": "GPU-shared-workspace",
                    "total_bytes": 8 * 1024**3,
                    "free_bytes": 4 * 1024**3,
                    "process_pids": [],
                }
            ],
            "reason": None,
        }


def wait_terminal(client: TestClient, identity: str) -> str:
    container = client.app.state.container
    scheduler = build_scheduler(container, sampler=GpuSampler())
    state = "queued"
    deadline = time.monotonic() + LIVENESS_TIMEOUT
    while time.monotonic() < deadline:
        scheduler.tick()
        response = client.get(f"/api/v1/validated-experiments/{identity}")
        assert response.status_code == 200, response.text
        state = response.json()["data"]["state"]
        if state in {"succeeded", "failed", "stopped", "cancelled"}:
            return state
        time.sleep(0.01)
    return state


def validate_and_save(client: TestClient, split: dict, name: str) -> str:
    validated = client.post(
        "/api/v1/training/validation",
        json={
            "config_text": CONFIG,
            "split_id": split["id"],
            "split_version": split["version"],
        },
    )
    assert validated.status_code == 200, validated.text
    data = validated.json()["data"]
    assert data["execution_supported"] is True, data
    saved = client.post(
        "/api/v1/validated-experiments",
        json={
            "name": name,
            "config_text": CONFIG,
            "split_text": data["split_text"],
            "split_id": data["split_id"],
            "split_version": data["split_version"],
            "receipt": data["receipt"],
        },
    )
    assert saved.status_code == 201, saved.text
    identity = saved.json()["data"]["id"]
    submitted = client.post(f"/api/v1/validated-experiments/{identity}/submit")
    assert submitted.status_code == 202, submitted.text
    return identity


def test_shared_workspace_lifecycle_through_routes(settings: Settings, tmp_path: Path, monkeypatch):
    registered = register_split(
        settings,
        "demo",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )
    configured = replace(
        settings,
        validation_secret="shared-workspace-secret",
        training_python=tmp_path / "missing-training-python",
        auto_index_catalog=False,
    )

    with TestClient(create_app(configured)) as client:
        container = client.app.state.container
        provider = container.provider
        experiment_root = configured.data_dir / "experiments"

        monkeypatch.setattr(provider, "components", lambda scope=None: COMPONENTS)
        monkeypatch.setattr(
            provider, "validate_structure", lambda config: {"valid": True, "components": COMPONENTS}
        )

        def control(operation: str, arguments: dict[str, Any], *, verify: bool = True) -> dict:
            assert operation == "prepare"
            directory = (
                experiment_root / arguments["experiment_id"] / "runs" / "fake-process"
            ).resolve()
            directory.mkdir(parents=True, exist_ok=True)
            config = yaml.safe_load(Path(str(arguments["config_path"])).read_text(encoding="utf-8"))
            (directory / "config.yaml").write_text(
                yaml.safe_dump(config, allow_unicode=True, sort_keys=False), encoding="utf-8"
            )
            return {
                "experiment_id": arguments["experiment_id"],
                "directory": str(directory),
                "config_sha256": hashlib.sha256(
                    (directory / "config.yaml").read_bytes()
                ).hexdigest(),
                "runtime": {"test": "true"},
            }

        monkeypatch.setattr(provider, "_control", control)

        def spawn(prepared: dict) -> dict:
            return {
                "experiment_id": prepared["experiment_id"],
                "intent_id": prepared["intent_id"],
                "directory": prepared["directory"],
                "directory_ref": prepared["directory_ref"],
                "input_manifest_sha256": prepared["input_manifest_sha256"],
                "provider_config_sha256": prepared["provider_config_sha256"],
                "requested_device": prepared["requested_device"],
                "provider_commit": prepared["provider_commit"],
                "runtime": {"test": "true"},
                "workspace": prepared.get("workspace"),
                "data_source_root": prepared.get("data_source_root"),
                "xq_raw_root": prepared.get("xq_raw_root"),
                "checkpoint": prepared.get("checkpoint"),
            }

        monkeypatch.setattr(provider, "spawn", spawn)
        monkeypatch.setattr(
            provider,
            "observe",
            lambda receipt: {
                "alive": False,
                "identity_matches": True,
                "exit_code": 0,
                "provider_status": "completed",
                "observed_at": "2026-12-07T00:00:00+00:00",
            },
        )

        first = validate_and_save(client, registered["split"], "first")
        assert wait_terminal(client, first) == "succeeded"
        first_receipt = container.training_runs.status(first)["receipt"]
        first_workspace = Path(first_receipt["workspace"])
        assert first_workspace.is_dir()
        assert first_receipt["data_source_root"] == str(first_workspace)

        second = validate_and_save(client, registered["split"], "second")
        assert wait_terminal(client, second) == "succeeded"
        second_receipt = container.training_runs.status(second)["receipt"]
        assert second_receipt["workspace"] == str(first_workspace)
        workspaces = sorted(
            path
            for path in (configured.data_dir / "workspaces").iterdir()
            if path.is_dir() and not path.name.startswith(".")
        )
        assert workspaces == [first_workspace]

        # A new split version must get its own workspace and link pool.
        split = container.splits.get(registered["split"]["id"])
        source = container.resources.list_sources(1, 10)["items"][0]
        updated = container.splits.update(
            split["id"],
            {
                "name": split["name"],
                "source_selections": [
                    {
                        "source_id": source["id"],
                        "expected_revision": source["revision"],
                        "battery_ids": list(registered["batteries"].values()),
                    }
                ],
                "method": "manual",
                "partitions": {
                    "train": [registered["batteries"]["a.pkl"]],
                    "val": [registered["batteries"]["c.pkl"]],
                    "test": [registered["batteries"]["b.pkl"]],
                },
            },
            split["revision"],
        )
        assert updated["version"] == 2

        third = validate_and_save(client, updated, "third")
        assert wait_terminal(client, third) == "succeeded"
        third_receipt = container.training_runs.status(third)["receipt"]
        third_workspace = Path(third_receipt["workspace"])
        assert third_workspace != first_workspace
        assert third_workspace.is_dir()

        # An experiment whose resources were materialised before shared
        # workspaces still runs from its own pool and workspace.
        legacy = validate_and_save(client, updated, "legacy")
        original = container.training_runs._resources

        def legacy_resources(
            binding: dict,
            experiment_id: str | None = None,
            config: dict | None = None,
        ) -> dict:
            # Simulate a snapshot prepared before shared workspaces: no config,
            # hence the experiment-owned data pool and no workspace identity.
            resources = original(binding, experiment_id)
            if experiment_id != legacy:
                return resources
            selected = resources["splits"]["split"]
            pool = Path(selected["data_pool"])
            selected.pop("workspace", None)
            selected.pop("workspace_fingerprint", None)
            selected.pop("workspace_root", None)
            assert pool.is_dir()
            return resources

        monkeypatch.setattr(container.training_runs, "_resources", legacy_resources)
        # The experiment was already queued; restart its start path by ticking.
        assert wait_terminal(client, legacy) == "succeeded"
        legacy_receipt = container.training_runs.status(legacy)["receipt"]
        assert legacy_receipt["workspace"] is None
        assert legacy_receipt["data_source_root"] == str(experiment_root / legacy / "data-pool")
        assert (experiment_root / legacy / "workspace").is_dir()
        current = sorted(
            path
            for path in (configured.data_dir / "workspaces").iterdir()
            if path.is_dir() and not path.name.startswith(".")
        )
        assert current == sorted([first_workspace, third_workspace])

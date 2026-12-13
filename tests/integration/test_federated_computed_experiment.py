"""A federated experiment through the platform's room start."""

from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import replace
from pathlib import Path

import pytest
import yaml

from batteryland.app.config import Settings
from batteryland.experiments.training.runs import StartCommand
from tests.app_support import api_client
from tests.support import register_split, train_config

ROOM = {
    "expected_clients": 2,
    "rounds": 2,
    "local_epochs": 1,
    "strategy": {"name": "fedavg", "parameters": {}},
}
CONFIG = train_config(
    seed=7,
    experiment="federated",
    epochs=99,
    factory="FakeDatasetFactory",
    task="FakeFederated",
    model={"type": "FakeModel", "params": {}},
)
ORDINARY = train_config(
    seed=7,
    experiment="ordinary",
    factory="FakeDatasetFactory",
    task="FakeTrain",
    model={"type": "FakeModel", "params": {}},
)


def configure(settings: Settings) -> Settings:
    return replace(
        settings,
        provider="tests.providers.fake_provider:create_provider",
        validation_secret="federated-secret",
        auto_index_catalog=False,
        training_python=Path(sys.executable),
    )


def federated_document(
    name: str = "联邦演示",
    settings: dict | None = None,
    *,
    split: dict | None = None,
    task_params: object = None,
    include_settings: bool = True,
) -> str:
    document = yaml.safe_load(CONFIG)
    if task_params is not None:
        document["task"]["params"] = task_params
    envelope: dict = {"name": name}
    if include_settings:
        envelope["federated"] = settings if settings is not None else ROOM
    if split is not None:
        envelope["split"] = split
    return yaml.safe_dump(
        {"batteryland": envelope, **document},
        allow_unicode=True,
        sort_keys=False,
    )


def ordinary_document(split: dict, *, federated: dict | None = None) -> str:
    document = yaml.safe_load(ORDINARY)
    envelope: dict = {"name": "ordinary", "split": split}
    if federated is not None:
        envelope["federated"] = federated
    return yaml.safe_dump(
        {"batteryland": envelope, **document},
        allow_unicode=True,
        sort_keys=False,
    )


def validate(client, config_text: str, checkpoint_id: str | None = None) -> dict:
    body: dict = {"config_text": config_text}
    if checkpoint_id is not None:
        body["checkpoint_id"] = checkpoint_id
    response = client.post("/api/v1/training/validation", json=body)
    assert response.status_code == 200, response.text
    return response.json()["data"]


def save(client, name: str, config_text: str, validated: dict) -> dict:
    response = client.post(
        "/api/v1/validated-experiments",
        json={
            "name": name,
            "config_text": config_text,
            "split_text": validated["split_text"],
            "receipt": validated["receipt"],
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["data"]


def start_command(config_text: str, validated: dict) -> StartCommand:
    return StartCommand(
        experiment_id="experiment-1",
        intent_id="intent-1",
        resolved_device="cuda:0",
        config_text=config_text,
        split_text=validated["split_text"],
        split_id=None,
        split_version=None,
        receipt=validated["receipt"],
    )


class ReachedSpawn(Exception):
    """Raised where start hands the prepared room to the provider process."""

    def __init__(self, prepared: dict) -> None:
        self.prepared = prepared
        super().__init__("reached spawn")


def stub_spawn(client) -> None:
    provider = client.app.state.container.provider

    def spawn(prepared: dict) -> dict:
        raise ReachedSpawn(prepared)

    provider.spawn = spawn  # type: ignore[method-assign]


def test_federated_validation_and_save_use_no_split(settings):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        validated = validate(client, config_text)

        assert validated["execution_supported"] is True, validated["limitations"]
        assert validated["split"] == {}
        assert validated["split_text"] == ""
        assert validated["split_id"] is None
        assert validated["split_version"] is None
        assert "federated_split_id" not in validated
        assert validated["federated"] == ROOM
        assert validated["receipt"]["split_ref"] is None
        assert validated["receipt"]["split_sha256"] == hashlib.sha256(b"").hexdigest()

        saved = save(client, "联邦演示", config_text, validated)

        assert saved["split_text"] == ""
        assert saved["split"] == {}
        assert saved["split_id"] is None
        assert saved["split_version"] is None
        assert "federated_split_id" not in saved
        assert saved["federated"] == ROOM
        assert saved["split_counts"] == {"train": 0, "val": 0, "test": 0}

        container = client.app.state.container
        with container.database.unit_of_work() as unit:
            row = unit.validated_inputs.get(saved["id"])
            assert row["split_text"] == ""
            assert row["split"] == {}
            assert row["split_id"] is None and row["split_version"] is None
            members = unit.validated_inputs.members(saved["id"], None, None, 1, 50)
            assert members["items"] == [] and members["total"] == 0

        assert container.results.round_progress(saved["id"]) == (0, 2)


def test_federated_start_writes_the_room_plan_and_no_split(settings):
    configured = configure(settings)
    config_text = federated_document()
    with api_client(configured, start_monitor=False) as client:
        validated = validate(client, config_text)
        save(client, "联邦演示", config_text, validated)
        stub_spawn(client)

        with pytest.raises(ReachedSpawn) as caught:
            client.app.state.container.training_runs.start(start_command(config_text, validated))

        prepared = caught.value.prepared
        assert prepared["federated"] is True
        for absent in ("data_source_root", "workspace", "allowed_source_roots", "xq_raw_root"):
            assert absent not in prepared
        directory = Path(prepared["directory"])
        plan = json.loads((directory / "federated.json").read_text(encoding="utf-8"))
        assert plan == {
            "version": 1,
            "name": "联邦演示",
            "strategy": {"name": "fedavg", "parameters": {}},
            "rounds": 2,
            "local_epochs": 1,
            "expected_clients": 2,
            "initial_weights": None,
        }
        assert not (directory / "federated").exists()
        inputs = configured.data_dir / "experiments" / "experiment-1" / "inputs"
        assert not (inputs / "split.json").exists()
        marker = json.loads((inputs / "start-intent.json").read_text(encoding="utf-8"))
        assert marker["split_sha256"] == hashlib.sha256(b"").hexdigest()


def test_an_ordinary_experiment_is_unaffected(settings):
    configured = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        registered = register_split(
            configured,
            "demo",
            ("a.pkl", "b.pkl", "c.pkl"),
            {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
            root_alias="demo",
        )
        split = registered["split"]
        config_text = ordinary_document({"id": split["id"], "version": split["version"]})
        response = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": config_text,
                "split_id": split["id"],
                "split_version": split["version"],
            },
        )
        assert response.status_code == 200, response.text
        validated = response.json()["data"]
        assert validated["execution_supported"] is True, validated["limitations"]
        assert validated["federated"] is None
        assert validated["split"]["train"] == ["a.pkl"]
        assert validated["split_text"]

        created = client.post(
            "/api/v1/validated-experiments",
            json={
                "name": "ordinary",
                "config_text": config_text,
                "split_text": validated["split_text"],
                "split_id": split["id"],
                "split_version": split["version"],
                "receipt": validated["receipt"],
            },
        )
        assert created.status_code == 201, created.text
        stored = created.json()["data"]
        assert stored["split_id"] == split["id"]
        assert stored["split_version"] == split["version"]
        assert stored["federated"] is None
        assert stored["split"] == validated["split"]


def test_a_federated_task_rejects_a_split(settings):
    configured = configure(settings)
    split = {"id": "split-1", "version": 1}
    config_text = federated_document(split=split)
    with api_client(configured, start_monitor=False) as client:
        validated = validate(client, config_text)

        assert validated["execution_supported"] is False
        assert "federated_split_not_allowed" in validated["limitations"]
        assert validated["federated"] is None

        response = client.post(
            "/api/v1/validated-experiments",
            json={
                "name": "联邦演示",
                "config_text": config_text,
                "split_text": "",
                "receipt": validated["receipt"],
            },
        )
        assert response.status_code == 422, response.text
        assert response.json()["data"]["error"] == "invalid_input"


def test_an_ordinary_task_rejects_room_settings(settings):
    configured = configure(settings)
    registered = register_split(
        configured,
        "demo",
        ("a.pkl", "b.pkl", "c.pkl"),
        {"train": ("a.pkl",), "val": ("b.pkl",), "test": ("c.pkl",)},
        root_alias="demo",
    )
    split = registered["split"]
    config_text = ordinary_document(
        {"id": split["id"], "version": split["version"]}, federated=ROOM
    )
    with api_client(configured, start_monitor=False) as client:
        response = client.post(
            "/api/v1/training/validation",
            json={
                "config_text": config_text,
                "split_id": split["id"],
                "split_version": split["version"],
            },
        )
        assert response.status_code == 200, response.text
        validated = response.json()["data"]

        assert validated["execution_supported"] is False
        assert "federated_settings_unexpected" in validated["limitations"]
        assert validated["federated"] is None

        created = client.post(
            "/api/v1/validated-experiments",
            json={
                "name": "ordinary",
                "config_text": config_text,
                "split_text": validated["split_text"],
                "split_id": split["id"],
                "split_version": split["version"],
                "receipt": validated["receipt"],
            },
        )
        assert created.status_code == 422, created.text
        assert created.json()["data"]["error"] == "invalid_input"


@pytest.mark.parametrize(
    ("settings_value", "code"),
    [
        (ROOM | {"expected_clients": 1}, "federated_expected_clients_invalid"),
        (ROOM | {"rounds": 0}, "federated_rounds_invalid"),
        (ROOM | {"local_epochs": 0}, "federated_local_epochs_invalid"),
        (ROOM | {"strategy": {"name": "mystery"}}, "federated_strategy_unknown"),
        (
            ROOM | {"strategy": {"name": "fedavg", "parameters": {"unknown": 1}}},
            "federated_strategy_parameters_invalid",
        ),
    ],
)
def test_room_setting_limitations_are_reported(settings, settings_value: dict, code: str):
    configured = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        validated = validate(client, federated_document(settings=settings_value))

        assert validated["execution_supported"] is False
        assert code in validated["limitations"]
        assert validated["federated"] is None


def test_missing_settings_and_task_parameters_are_reported(settings):
    configured = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        missing = validate(client, federated_document(include_settings=False))

        assert "federated_settings_missing" in missing["limitations"]
        assert missing["execution_supported"] is False

        parameters = validate(client, federated_document(task_params={"rounds": 2}))

        assert "federated_parameters_invalid" in parameters["limitations"]
        assert parameters["execution_supported"] is False

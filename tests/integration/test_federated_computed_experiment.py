"""Federated training through the computed YAML envelope."""

from __future__ import annotations

import pytest
import yaml
from sqlalchemy import func, select

from batteryland.app.composition import build_scheduler
from batteryland.common.errors import DomainError
from batteryland.db.models import FederatedSplitRow
from batteryland.experiments.training.runs import StartCommand
from batteryland.providers.records import Decision
from tests.app_support import api_client
from tests.integration.test_federated_workflow import (
    CONFIG,
    FederatedTrainingStub,
    GpuSampler,
    configure,
    stub_gateway,
)
from tests.integration.test_federated_workflow import (
    validate as validate_legacy,
)

SETTINGS = {"method": "random", "client_count": 2, "seed": 42}


def partitioned_config(base: dict, settings: dict, name: str = "partitioned") -> str:
    document = yaml.safe_load(CONFIG)
    return yaml.safe_dump(
        {
            "batteryland": {
                "name": name,
                "split": {"id": base["id"], "version": base["version"]},
                "federated": settings,
            },
            **document,
        },
        allow_unicode=True,
        sort_keys=False,
    )


def row_count(client) -> int:
    with client.app.state.container.database.unit_of_work() as unit:
        return unit.session.scalar(select(func.count()).select_from(FederatedSplitRow))


def row_for(client, content_hash: str) -> dict | None:
    with client.app.state.container.database.unit_of_work() as unit:
        return unit.federated_splits.find_by_content_hash(content_hash)


def validate_computed(client, config_text: str, base: dict) -> dict:
    response = client.post(
        "/api/v1/training/validation",
        json={
            "config_text": config_text,
            "split_id": base["id"],
            "split_version": base["version"],
        },
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def save(client, name: str, config_text: str, validated: dict, base: dict) -> dict:
    response = client.post(
        "/api/v1/validated-experiments",
        json={
            "name": name,
            "config_text": config_text,
            "split_text": validated["split_text"],
            "split_id": base["id"],
            "split_version": base["version"],
            "receipt": validated["receipt"],
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["data"]


def test_preview_and_computed_validation_write_nothing(settings):
    configured, base = configure(settings)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        assert row_count(client) == 0

        preview = client.post(
            "/api/v1/federated-splits/preview",
            json={
                "base_split_id": base["id"],
                "base_split_version": base["version"],
                **SETTINGS,
            },
        )
        assert preview.status_code == 200, preview.text
        data = preview.json()["data"]
        assert data["base_split_id"] == base["id"]
        assert data["base_split_version"] == base["version"]
        assert len(data["content_hash"]) == 64
        assert len(data["settings_sha256"]) == 64
        assert row_count(client) == 0

        config_text = partitioned_config(base, SETTINGS)
        validated = validate_computed(client, config_text, base)

        assert validated["split_id"] == base["id"]
        assert validated["split_version"] == base["version"]
        assert validated["federated_split_id"] is None
        assert validated["execution_supported"] is True
        summary = validated["federated"]
        assert summary["base_split_id"] == base["id"]
        assert summary["base_split_version"] == base["version"]
        assert summary["client_count"] == 2
        assert [item["member_count"] for item in summary["clients"]] == [1, 1]
        assert summary["val_count"] == 1
        assert summary["test_count"] == 1
        assert len(summary["content_hash"]) == 64
        assert len(summary["settings_sha256"]) == 64
        assert validated["receipt"]["split_ref"] == {
            "federated": {
                "base_split": {"id": base["id"], "version": base["version"]},
                "settings_sha256": summary["settings_sha256"],
                "content_hash": summary["content_hash"],
            }
        }
        assert row_count(client) == 0


def test_computed_save_reuses_identity_and_keeps_the_auto_row(settings):
    configured, base = configure(settings)
    config_text = partitioned_config(base, SETTINGS)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        validated = validate_computed(client, config_text, base)
        first = save(client, "partitioned", config_text, validated, base)

        assert first["split_id"] is None
        assert first["split_version"] is None
        assert first["federated_split_id"]
        row = row_for(client, validated["federated"]["content_hash"])
        assert row is not None
        assert row["id"] == first["federated_split_id"]
        assert row["name"] == "auto:" + validated["federated"]["content_hash"][:16]
        assert row["base_split_id"] == base["id"]
        assert row["base_split_version"] == base["version"]
        assert row_count(client) == 1
        audits = client.get(
            "/api/v1/operation-logs", params={"category": "federated_split"}
        ).json()["data"]
        assert audits["total"] == 0

        repeated = save(client, "partitioned", config_text, validated, base)
        assert repeated["federated_split_id"] == first["federated_split_id"]
        assert row_count(client) == 1

        changed = validate_computed(
            client,
            partitioned_config(base, SETTINGS | {"seed": 43}),
            base,
        )
        second_row_id = save(
            client,
            "partitioned",
            partitioned_config(base, SETTINGS | {"seed": 43}),
            changed,
            base,
        )["federated_split_id"]
        assert second_row_id != first["federated_split_id"]
        assert row_count(client) == 2

        assert client.delete(f"/api/v1/validated-experiments/{first['id']}").status_code == 200
        assert row_for(client, validated["federated"]["content_hash"]) is not None


def test_receipt_for_one_settings_cannot_save_another(settings):
    configured, base = configure(settings)
    first_config = partitioned_config(base, SETTINGS)
    second_settings = SETTINGS | {"seed": 43}
    second_config = partitioned_config(base, second_settings)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        validated = validate_computed(client, first_config, base)

        response = client.post(
            "/api/v1/validated-experiments",
            json={
                "name": "tampered",
                "config_text": second_config,
                "split_text": validated["split_text"],
                "split_id": base["id"],
                "split_version": base["version"],
                "receipt": validated["receipt"],
            },
        )

        assert response.status_code == 422, response.text
        assert response.json()["data"]["error"] == "invalid_input"
        assert row_count(client) == 0


def test_start_refuses_a_row_switched_behind_the_receipt(settings):
    configured, base = configure(settings)
    settings_a = SETTINGS
    settings_b = SETTINGS | {"seed": 43}
    config_a = partitioned_config(base, settings_a)
    config_b = partitioned_config(base, settings_b)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        validated_a = validate_computed(client, config_a, base)
        saved_a = save(client, "partitioned", config_a, validated_a, base)
        validated_b = validate_computed(client, config_b, base)
        saved_b = save(client, "partitioned", config_b, validated_b, base)

        assert saved_a["federated_split_id"] != saved_b["federated_split_id"]

        with pytest.raises(DomainError) as error:
            client.app.state.container.training_runs.start(
                StartCommand(
                    experiment_id="experiment-1",
                    intent_id="intent-1",
                    resolved_device="cuda:0",
                    config_text=config_a,
                    split_text=validated_a["split_text"],
                    split_id=None,
                    split_version=None,
                    federated_split_id=saved_b["federated_split_id"],
                    receipt=validated_a["receipt"],
                )
            )

        # The envelope is valid for both settings; start must still refuse the
        # row whose stored partition was generated from the other settings.
        assert error.value.symbol == "invalid_input"
        assert (
            error.value.message
            == "The stored federated split does not match the experiment document"
        )


class ReachedProcessStage(Exception):
    """Raised where start first prepares the run, after every input check."""


def stop_before_run_preparation(client) -> None:
    runs = client.app.state.container.training_runs
    runs.gateway.components = lambda scope=None: []
    runs.gateway.evaluate = lambda config, split: Decision(True, ())

    def stop(binding, identity, config):
        raise ReachedProcessStage

    runs._resources = stop


def start_command(
    config_text: str, validated: dict, saved: dict, legacy: bool = False
) -> StartCommand:
    return StartCommand(
        experiment_id="experiment-1",
        intent_id="intent-1",
        resolved_device="cuda:0",
        config_text=config_text,
        split_text=validated["split_text"],
        split_id=None,
        split_version=None,
        federated_split_id=saved["federated_split_id"],
        receipt=validated["receipt"],
    )


def test_computed_start_passes_every_input_check(settings):
    configured, base = configure(settings)
    config_text = partitioned_config(base, SETTINGS)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        validated = validate_computed(client, config_text, base)
        saved = save(client, "partitioned", config_text, validated, base)
        stop_before_run_preparation(client)

        # The scheduler passes the stored row id; the envelope declares settings.
        with pytest.raises(ReachedProcessStage):
            client.app.state.container.training_runs.start(
                start_command(config_text, validated, saved)
            )


def test_legacy_start_passes_every_input_check(settings):
    configured, base = configure(settings)
    config_text = partitioned_config(base, SETTINGS)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        validated = validate_computed(client, config_text, base)
        saved = save(client, "partitioned", config_text, validated, base)

        document = yaml.safe_load(config_text)
        del document["batteryland"]["split"], document["batteryland"]["federated"]
        document["batteryland"]["federated_split"] = saved["federated_split_id"]
        legacy_text = yaml.safe_dump(document, sort_keys=False)
        legacy_validated = validate_legacy(client, legacy_text, saved["federated_split_id"])
        assert legacy_validated["receipt"]["split_ref"] == {
            "federated_id": saved["federated_split_id"]
        }
        stop_before_run_preparation(client)

        with pytest.raises(ReachedProcessStage):
            client.app.state.container.training_runs.start(
                start_command(legacy_text, legacy_validated, saved)
            )


def test_computed_experiment_starts_the_generated_row(settings):
    configured, base = configure(settings)
    config_text = partitioned_config(base, SETTINGS)
    with api_client(configured, start_monitor=False) as client:
        stub_gateway(client)
        validated = validate_computed(client, config_text, base)
        saved = save(client, "partitioned", config_text, validated, base)
        assert client.post(f"/api/v1/validated-experiments/{saved['id']}/submit").status_code == 202

        container = client.app.state.container
        sampler = GpuSampler()
        training = FederatedTrainingStub(configured.data_dir)
        scheduler = build_scheduler(
            container,
            data_dir=configured.data_dir,
            sampler=sampler,
            training=training,
        )
        scheduler.tick()
        assert scheduler.last_action == "waiting-for-gpu"
        sampler.available = True
        scheduler.tick()
        assert training.starts == 1
        training.alive = False
        scheduler.tick()

        experiment = client.get(f"/api/v1/validated-experiments/{saved['id']}").json()["data"]
        assert experiment["state"] == "succeeded", experiment
        assert experiment["federated_split_id"] == saved["federated_split_id"]

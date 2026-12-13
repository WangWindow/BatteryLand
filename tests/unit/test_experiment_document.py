import pytest
import yaml

from batteryland.common.errors import DomainError
from batteryland.experiments.document.yaml import (
    check_envelope,
    parse_document,
    split_document,
)

NATIVE = {
    "mate": {"device": "auto"},
    "datafactory": {"type": "BatteryLifeDatasetFactory", "params": {"dataset": "demo"}},
}
SETTINGS = {
    "expected_clients": 2,
    "rounds": 2,
    "local_epochs": 1,
    "strategy": {"name": "fedavg", "parameters": {}},
}


def document(envelope: dict) -> dict:
    return {"batteryland": envelope, **NATIVE}


def federated_config(settings: dict | None = None, *, params: object = None) -> dict:
    task: dict = {"type": "BatteryLifeFederated"}
    if params is not None:
        task["params"] = params
    return {"task": task, "batteryland": {"name": "federated", "federated": settings or SETTINGS}}


def test_native_document_has_no_envelope() -> None:
    config, envelope = parse_document(yaml.safe_dump(NATIVE, sort_keys=False))

    assert config == NATIVE
    assert envelope is None


def test_envelope_is_split_from_the_provider_configuration() -> None:
    payload = document(
        {
            "name": "listed",
            "split": {"id": "split-1", "version": 3},
            "checkpoint": "checkpoint-1",
        }
    )

    config, envelope = parse_document(yaml.safe_dump(payload, sort_keys=False))

    assert config == NATIVE
    assert envelope == {
        "name": "listed",
        "split": {"id": "split-1", "version": 3},
        "checkpoint": "checkpoint-1",
    }


def test_federated_settings_are_kept_for_the_task_kind_rules() -> None:
    payload = document({"name": "federated", "federated": SETTINGS})

    config, envelope = split_document(payload)

    assert config == NATIVE
    assert envelope == {"name": "federated", "federated": SETTINGS}


def test_an_envelope_that_names_only_the_experiment_parses() -> None:
    config, envelope = split_document(document({"name": "unbound"}))

    assert config == NATIVE
    assert envelope == {"name": "unbound"}


@pytest.mark.parametrize(
    "envelope",
    [
        {"name": "x", "split": None},
        {"split": {"id": "s", "version": 1}},
        {"name": "", "split": {"id": "s", "version": 1}},
        {"name": "x", "split": {"id": "", "version": 1}},
        {"name": "x", "split": {"id": "s", "version": 0}},
        {"name": "x", "split": {"id": "s", "version": True}},
        {"name": "x", "split": {"id": "s", "version": "1"}},
        {"name": "x", "split": {"id": "s", "version": 1, "extra": True}},
        {"name": "x", "split": {"id": "s", "version": 1}, "checkpoint": None},
        {"name": "x", "split": {"id": "s", "version": 1}, "unknown": "value"},
        {"name": "x", "federated_split": "federated-1"},
    ],
)
def test_invalid_envelope_is_rejected(envelope: dict) -> None:
    with pytest.raises(DomainError) as error:
        split_document(document(envelope))

    assert error.value.symbol == "invalid_input"


@pytest.mark.parametrize(
    ("split_id", "split_version"),
    [("other", 3), ("split-1", 4)],
)
def test_envelope_split_must_match_submitted_reference(split_id: str, split_version: int) -> None:
    envelope = {"name": "listed", "split": {"id": "split-1", "version": 3}}

    with pytest.raises(DomainError, match="batteryland.split"):
        check_envelope(
            {"task": {"type": "BatteryLifeRun"}},
            envelope,
            name=None,
            split_id=split_id,
            split_version=split_version,
            checkpoint_id=None,
            task_kind="train",
        )


def test_plain_task_rejects_federated_settings() -> None:
    envelope = {"name": "listed", "federated": SETTINGS}

    with pytest.raises(DomainError, match="batteryland.federated"):
        check_envelope(
            {"task": {"type": "BatteryLifeRun"}},
            envelope,
            name=None,
            split_id=None,
            split_version=None,
            checkpoint_id=None,
            task_kind="train",
        )


def test_envelope_requires_its_split_when_it_exists() -> None:
    with pytest.raises(DomainError, match="batteryland.split"):
        check_envelope(
            {"task": {"type": "BatteryLifeRun"}},
            {"name": "listed"},
            name=None,
            split_id="split-1",
            split_version=3,
            checkpoint_id=None,
            task_kind="train",
        )


def test_federated_envelope_requires_the_room_settings() -> None:
    with pytest.raises(DomainError, match="batteryland.federated"):
        check_envelope(
            {"task": {"type": "BatteryLifeFederated"}},
            {"name": "federated"},
            name=None,
            split_id=None,
            split_version=None,
            checkpoint_id=None,
            task_kind="federated",
        )


def test_federated_envelope_forbids_a_split() -> None:
    envelope = {
        "name": "federated",
        "split": {"id": "split-1", "version": 1},
        "federated": SETTINGS,
    }

    with pytest.raises(DomainError, match="batteryland.split"):
        check_envelope(
            federated_config(),
            envelope,
            name=None,
            split_id=None,
            split_version=None,
            checkpoint_id=None,
            task_kind="federated",
        )


def test_federated_envelope_accepts_the_room_settings() -> None:
    config = federated_config()
    envelope = config["batteryland"]

    check_envelope(
        config,
        envelope,
        name=None,
        split_id=None,
        split_version=None,
        checkpoint_id=None,
        task_kind="federated",
    )


def test_federated_task_rejects_non_empty_task_parameters() -> None:
    config = federated_config(params={"rounds": 2})

    with pytest.raises(DomainError, match="task.params"):
        check_envelope(
            config,
            config["batteryland"],
            name=None,
            split_id=None,
            split_version=None,
            checkpoint_id=None,
            task_kind="federated",
        )


def test_envelope_name_and_checkpoint_are_checked_only_when_supplied() -> None:
    envelope = {"name": "listed", "split": {"id": "split-1", "version": 3}}

    check_envelope(
        {"task": {"type": "BatteryLifeRun"}},
        envelope,
        name=None,
        split_id="split-1",
        split_version=3,
        checkpoint_id=None,
        task_kind="train",
    )
    with pytest.raises(DomainError, match="name"):
        check_envelope(
            {"task": {"type": "BatteryLifeRun"}},
            envelope,
            name="different",
            split_id="split-1",
            split_version=3,
            checkpoint_id=None,
            task_kind="train",
        )
    with pytest.raises(DomainError, match="checkpoint"):
        check_envelope(
            {"task": {"type": "BatteryLifeRun"}},
            envelope,
            name=None,
            split_id="split-1",
            split_version=3,
            checkpoint_id="checkpoint-1",
            task_kind="train",
        )

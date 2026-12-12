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


def document(envelope: dict) -> dict:
    return {"batteryland": envelope, **NATIVE}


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


def test_federated_envelope_is_accepted() -> None:
    payload = document({"name": "federated", "federated_split": "federated-1"})

    config, envelope = split_document(payload)

    assert config == NATIVE
    assert envelope == {"name": "federated", "federated_split": "federated-1"}


@pytest.mark.parametrize(
    "envelope",
    [
        {"name": "x"},
        {"name": "x", "split": None},
        {"name": "x", "federated_split": None},
        {"name": "x", "split": {"id": "s", "version": 1}, "federated_split": "f"},
        {"name": "x", "split": {"id": "s", "version": 1}, "federated_split": None},
        {"split": {"id": "s", "version": 1}},
        {"name": "", "split": {"id": "s", "version": 1}},
        {"name": "x", "split": {"id": "", "version": 1}},
        {"name": "x", "split": {"id": "s", "version": 0}},
        {"name": "x", "split": {"id": "s", "version": True}},
        {"name": "x", "split": {"id": "s", "version": "1"}},
        {"name": "x", "split": {"id": "s", "version": 1, "extra": True}},
        {"name": "x", "split": {"id": "s", "version": 1}, "checkpoint": None},
        {"name": "x", "split": {"id": "s", "version": 1}, "unknown": "value"},
    ],
)
def test_invalid_envelope_is_rejected(envelope: dict) -> None:
    with pytest.raises(DomainError) as error:
        split_document(document(envelope))

    assert error.value.symbol == "invalid_input"


@pytest.mark.parametrize(
    "binding",
    [
        {"split_id": "other", "split_version": 3, "federated_split_id": None},
        {"split_id": "split-1", "split_version": 4, "federated_split_id": None},
        {"split_id": "split-1", "split_version": 3, "federated_split_id": "federated-1"},
    ],
)
def test_envelope_split_must_match_submitted_reference(binding: dict) -> None:
    envelope = {"name": "listed", "split": {"id": "split-1", "version": 3}}

    with pytest.raises(DomainError) as error:
        check_envelope(envelope, name=None, checkpoint_id=None, **binding)

    assert error.value.symbol == "invalid_input"


def test_envelope_federated_split_and_checkpoint_must_match() -> None:
    envelope = {"name": "listed", "federated_split": "federated-1"}

    check_envelope(
        envelope,
        name=None,
        split_id=None,
        split_version=None,
        federated_split_id="federated-1",
        checkpoint_id=None,
    )
    with pytest.raises(DomainError, match="federated_split"):
        check_envelope(
            envelope,
            name=None,
            split_id=None,
            split_version=None,
            federated_split_id="federated-2",
            checkpoint_id=None,
        )
    with pytest.raises(DomainError, match="checkpoint"):
        check_envelope(
            envelope,
            name=None,
            split_id=None,
            split_version=None,
            federated_split_id="federated-1",
            checkpoint_id="checkpoint-1",
        )


def test_envelope_name_is_checked_only_when_supplied() -> None:
    envelope = {"name": "listed", "split": {"id": "split-1", "version": 3}}

    check_envelope(
        envelope,
        name=None,
        split_id="split-1",
        split_version=3,
        federated_split_id=None,
        checkpoint_id=None,
    )
    with pytest.raises(DomainError, match="name"):
        check_envelope(
            envelope,
            name="different",
            split_id="split-1",
            split_version=3,
            federated_split_id=None,
            checkpoint_id=None,
        )


def test_federated_settings_compose_with_the_base_split() -> None:
    payload = document(
        {
            "name": "partitioned",
            "split": {"id": "split-1", "version": 3},
            "federated": {"method": "dirichlet", "client_count": 4, "alpha": 0.5, "seed": 9},
        }
    )

    config, envelope = split_document(payload)

    assert config == NATIVE
    assert envelope == {
        "name": "partitioned",
        "split": {"id": "split-1", "version": 3},
        "federated": {
            "method": "dirichlet",
            "client_count": 4,
            "ratio": None,
            "alpha": 0.5,
            "seed": 9,
        },
    }

    check_envelope(
        envelope,
        name=None,
        split_id="split-1",
        split_version=3,
        federated_split_id=None,
        checkpoint_id=None,
        task_kind="federated",
    )
    check_envelope(
        envelope,
        name=None,
        split_id=None,
        split_version=None,
        federated_split_id=None,
        checkpoint_id=None,
        task_kind="federated",
        federated_base_split={"id": "split-1", "version": 3},
    )


@pytest.mark.parametrize(
    "envelope",
    [
        {"name": "x", "federated": {"method": "random", "client_count": 2, "seed": 1}},
        {
            "name": "x",
            "federated_split": "federated-1",
            "federated": {"method": "random", "client_count": 2, "seed": 1},
        },
        {
            "name": "x",
            "split": {"id": "s", "version": 1},
            "federated_split": "federated-1",
            "federated": {"method": "random", "client_count": 2, "seed": 1},
        },
    ],
)
def test_federated_settings_require_their_own_split_form(envelope: dict) -> None:
    with pytest.raises(DomainError) as error:
        split_document(document(envelope))

    assert error.value.symbol == "invalid_input"


def test_federated_envelope_is_legal_only_on_a_federated_task() -> None:
    envelope = {
        "name": "partitioned",
        "split": {"id": "split-1", "version": 3},
        "federated": {"method": "random", "client_count": 2, "seed": 1},
    }

    with pytest.raises(DomainError) as wrong_task:
        check_envelope(
            envelope,
            name=None,
            split_id="split-1",
            split_version=3,
            federated_split_id=None,
            checkpoint_id=None,
            task_kind="train",
        )
    assert wrong_task.value.symbol == "unsupported_capability"

    with pytest.raises(DomainError, match="federated base split"):
        check_envelope(
            envelope,
            name=None,
            split_id=None,
            split_version=None,
            federated_split_id=None,
            checkpoint_id=None,
            task_kind="federated",
            federated_base_split={"id": "split-2", "version": 3},
        )

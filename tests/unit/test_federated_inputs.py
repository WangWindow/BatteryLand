"""Malformed federated clients never publish the committed ``federated.json``."""

from __future__ import annotations

from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform.data_formats import DeeplatformDataFormats
from batteryland.providers.deeplatform.execution.federated_inputs import (
    write_federated_inputs,
)

PARAMETERS = {
    "strategy": {"name": "fedavg", "parameters": {}},
    "rounds": 2,
    "local_epochs": 1,
}


def _info(clients: list[object]) -> dict:
    return {
        "payload": {"dataset": "demo", "val": ["val.pkl"], "test": ["test.pkl"]},
        "clients": clients,
    }


@pytest.mark.parametrize(
    ("clients", "symbol", "message"),
    [
        (
            [
                {"name": "client-1", "files": ["a.pkl"]},
                {"files": ["b.pkl"]},
            ],
            "integration_precondition_failed",
            "Federated client is invalid",
        ),
        (
            [
                {"name": "client-1", "files": ["a.pkl"]},
                "client-2",
            ],
            "integration_precondition_failed",
            "Federated client is invalid",
        ),
        (
            [
                {"name": "client-1", "files": ["a.pkl"]},
                {"name": "client-2", "files": ["../escape.pkl"]},
            ],
            "invalid_input",
            "Split train must contain plain file names",
        ),
    ],
)
def test_malformed_client_rejects_without_committing_federated_json(
    tmp_path: Path,
    clients: list[object],
    symbol: str,
    message: str,
) -> None:
    directory = tmp_path / "run"
    formats = DeeplatformDataFormats(tmp_path / "provider")

    with pytest.raises(DomainError) as error:
        write_federated_inputs(
            directory,
            _info(clients),
            PARAMETERS,
            None,
            data_formats=formats,
        )

    assert error.value.symbol == symbol
    assert error.value.message == message
    # Earlier clients may already be staged, but the committed index is not.
    assert (directory / "federated" / "client-0001.json").is_file()
    assert not (directory / "federated.json").exists()

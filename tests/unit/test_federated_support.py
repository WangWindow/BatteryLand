"""The provider capability is inspectable without loading torch."""

from __future__ import annotations

from pathlib import Path

from batteryland.app.config import Settings
from batteryland.providers.deeplatform.gateway import DeeplatformGateway
from batteryland.providers.federated import FederatedSupport
from tests.providers.fake_provider import create_provider as create_fake


def test_deeplatform_lists_federated_strategies_and_their_schemas(tmp_path: Path) -> None:
    provider = DeeplatformGateway(Settings(data_dir=tmp_path / "state"))

    support = provider.federated_support()

    assert isinstance(support, FederatedSupport)
    assert support.runner == "deeplatform/federated-runner/v1"
    by_name = {strategy.name: strategy for strategy in support.strategies}
    assert set(by_name) == {"fedavg", "fedprox", "fedopt", "scaffold"}
    assert by_name["fedavg"].parameters["properties"] == {}
    assert by_name["fedprox"].parameters["required"] == ["mu"]
    assert by_name["fedprox"].parameters["properties"]["mu"]["minimum"] == 0
    assert by_name["fedopt"].parameters["properties"]["server_optimizer"]["enum"] == [
        "adam",
        "sgd",
        "yogi",
        "adagrad",
    ]
    assert by_name["fedopt"].parameters["additionalProperties"] is False
    assert (
        by_name["scaffold"].parameters["properties"]["scaffold_server_lr"]["exclusiveMinimum"] == 0
    )


def test_fake_provider_declares_a_federated_room_capability(tmp_path: Path) -> None:
    provider = create_fake(Settings(data_dir=tmp_path / "state"))

    support = provider.federated_support()

    assert isinstance(support, FederatedSupport)
    assert support.task_type == "FakeFederated"
    assert support.runner == "fake/federated-room/v1"
    assert [strategy.name for strategy in support.strategies] == ["fedavg"]
    assert support.parameters == {
        "type": "object",
        "properties": {},
        "additionalProperties": False,
    }

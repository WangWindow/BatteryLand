"""Strategy bookkeeping that needs no training framework."""

from __future__ import annotations

import pytest

from batteryland.provider.federated import FederatedStrategy
from batteryland.providers.deeplatform.federated.fedavg import FedAvg
from batteryland.providers.deeplatform.federated.fedopt import FedOpt
from batteryland.providers.deeplatform.federated.fedprox import FedProx
from batteryland.providers.deeplatform.federated.scaffold import Scaffold


def test_strategy_state_round_trips_through_save_and_load() -> None:
    state = {"round": 2, "control_variate": [0.5, -1.0]}

    for strategy in (FedAvg(), FedProx(mu=0.25), FedOpt(), Scaffold()):
        payload = strategy.save_state(state)
        assert payload == state
        assert strategy.load_state(payload) == state
        assert payload is not state


def test_all_strategies_implement_the_protocol() -> None:
    assert isinstance(FedAvg(), FederatedStrategy)
    assert isinstance(FedProx(mu=0.1), FederatedStrategy)
    assert isinstance(FedOpt(server_optimizer="adam"), FederatedStrategy)
    assert isinstance(Scaffold(scaffold_server_lr=0.5), FederatedStrategy)


def test_fedprox_rejects_invalid_mu() -> None:
    with pytest.raises(ValueError):
        FedProx(mu=-1.0)
    with pytest.raises(ValueError):
        FedProx(mu=float("nan"))


def test_fedopt_rejects_invalid_parameters() -> None:
    for parameters in (
        {"server_optimizer": "rmsprop"},
        {"server_optimizer": 1},
        {"server_lr": 0},
        {"server_lr": float("inf")},
        {"server_beta1": 1.0},
        {"server_beta2": -0.1},
        {"server_tau": 0},
    ):
        with pytest.raises(ValueError):
            FedOpt(**parameters)


def test_scaffold_rejects_invalid_parameters() -> None:
    for value in (0, -1.0, float("nan"), float("inf")):
        with pytest.raises(ValueError):
            Scaffold(scaffold_server_lr=value)

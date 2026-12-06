"""Strategy bookkeeping that needs no training framework."""

from __future__ import annotations

import pytest

from batteryland.provider.federated import FederatedStrategy
from batteryland.providers.deeplatform.federated.fedavg import FedAvg
from batteryland.providers.deeplatform.federated.fedprox import FedProx


def test_strategy_state_round_trips_through_save_and_load() -> None:
    state = {"round": 2, "control_variate": [0.5, -1.0]}

    for strategy in (FedAvg(), FedProx(mu=0.25)):
        payload = strategy.save_state(state)
        assert payload == state
        assert strategy.load_state(payload) == state


def test_both_strategies_implement_the_protocol() -> None:
    assert isinstance(FedAvg(), FederatedStrategy)
    assert isinstance(FedProx(mu=0.1), FederatedStrategy)


def test_fedprox_rejects_invalid_mu() -> None:
    with pytest.raises(ValueError):
        FedProx(mu=-1.0)
    with pytest.raises(ValueError):
        FedProx(mu=float("nan"))

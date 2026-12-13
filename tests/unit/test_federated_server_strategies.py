"""Server-half strategy details the paired strategy tests do not exercise."""

from __future__ import annotations

import numpy as np
import pytest

from batteryland_federated.contract import ClientUpdate, FederatedClient
from batteryland_federated.strategies import fedopt, fedprox, scaffold
from batteryland_federated.strategies.base import FedAvgServer, weighted_average
from batteryland_federated.strategies.registry import (
    STRATEGIES,
    create_strategy,
    find_strategy,
)

CLIENTS = [FederatedClient("site-a"), FederatedClient("site-b")]

STRATEGY_DESCRIPTIONS = {
    "fedavg": "按样本数加权平均各客户端的模型。",
    "fedprox": "在 FedAvg 上加近端项，本地训练时向全局模型靠拢，强度由 mu 控制。",
    "fedopt": "服务端用自适应优化器（Adam、带动量的 SGD、Yogi 或 Adagrad）聚合各客户端的更新。",
    "scaffold": "用控制变量校正各客户端的梯度偏差。",
}


def test_every_strategy_has_its_chinese_description() -> None:
    assert {strategy.name: strategy.description for strategy in STRATEGIES} == (
        STRATEGY_DESCRIPTIONS
    )


def _updates(*, samples: tuple[int, int] = (1, 1)) -> list[ClientUpdate]:
    return [
        ClientUpdate(
            client="site-a",
            parameters={"w": np.array([2.0], dtype=np.float32)},
            samples=samples[0],
        ),
        ClientUpdate(
            client="site-b",
            parameters={"w": np.array([4.0], dtype=np.float32)},
            samples=samples[1],
        ),
    ]


def test_weighted_average_uses_sample_counts() -> None:
    averaged = weighted_average(_updates(samples=(1, 3)))
    np.testing.assert_allclose(averaged["w"], np.array([3.5], dtype=np.float32))


def test_weighted_average_refuses_empty_or_mismatched_updates() -> None:
    with pytest.raises(ValueError):
        weighted_average([])
    with pytest.raises(ValueError):
        weighted_average(
            [
                ClientUpdate("site-a", {"w": np.array([1.0], dtype=np.float32)}, 0),
                ClientUpdate("site-b", {"w": np.array([1.0], dtype=np.float32)}, 0),
            ]
        )
    mismatched = _updates()
    mismatched[1] = ClientUpdate(
        client="site-b",
        parameters={"other": np.array([1.0], dtype=np.float32)},
        samples=1,
    )
    with pytest.raises(ValueError):
        weighted_average(mismatched)


def test_fedavg_context_is_empty_for_every_client() -> None:
    strategy = FedAvgServer()
    state = strategy.initialize({"w": np.zeros(1, dtype=np.float32)}, CLIENTS, {})
    assert strategy.client_context(state, CLIENTS[0]) == {}
    assert strategy.client_context(state, CLIENTS[1]) == {}


def test_fedprox_server_validates_mu_and_aggregates_like_fedavg() -> None:
    with pytest.raises(ValueError):
        fedprox.FedProxServer(mu=-1.0)
    strategy = fedprox.FedProxServer(mu=0.2)
    state = strategy.initialize({"w": np.zeros(1, dtype=np.float32)}, CLIENTS, {})
    result = strategy.aggregate(_updates(), state, {})
    np.testing.assert_allclose(result.parameters["w"], np.array([3.0], dtype=np.float32))


def test_fedopt_adam_first_step_matches_the_scalar_reference() -> None:
    strategy = fedopt.FedOptServer(
        server_optimizer="adam",
        server_lr=0.01,
        server_beta1=0.9,
        server_beta2=0.99,
        server_tau=0.01,
    )
    state = strategy.initialize({"w": np.zeros(1, dtype=np.float32)}, CLIENTS, {})
    result = strategy.aggregate(_updates(), state, {})
    assert result.state["t"] == 1
    expected = 0.01 * (3.0 / 3.01)
    np.testing.assert_allclose(
        result.parameters["w"], np.array([expected], dtype=np.float32), rtol=1e-6
    )


def test_registry_builds_concrete_server_halves() -> None:
    assert find_strategy("FedAvg") is not None
    assert find_strategy("  fedavg  ") is not None
    assert isinstance(create_strategy("fedavg")[0], FedAvgServer)
    assert isinstance(create_strategy("fedprox", {"mu": 0.1})[0], fedprox.FedProxServer)
    assert isinstance(
        create_strategy("fedopt", {"server_optimizer": "sgd"})[0], fedopt.FedOptServer
    )
    assert isinstance(create_strategy("scaffold")[0], scaffold.ScaffoldServer)

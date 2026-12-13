"""Feed-forward strategy math that needs no training framework (NumPy only)."""

from __future__ import annotations

import numpy as np
import pytest

from batteryland_federated.contract import (
    ClientStrategy,
    ClientUpdate,
    FederatedClient,
    LocalSession,
    LocalTrainingResult,
    ServerStrategy,
)
from batteryland_federated.strategies.registry import create_strategy

CONFIG = {"client_name": "client-a", "local_learning_rate": 0.1}


class Trainer:
    """A one-parameter numpy trainer that applies a strategy's objective."""

    def __init__(
        self,
        name: str,
        target: float,
        *,
        steps: int = 3,
        learning_rate: float = 0.1,
        samples: int = 4,
        objective_gradient=None,
    ) -> None:
        self._client = FederatedClient(name=name)
        self.global_parameters = {"w": np.array([0.0], dtype=np.float64)}
        self.target = target
        self.steps = steps
        self.learning_rate = learning_rate
        self.samples = samples
        # The strategies in this file add a linear or quadratic penalty.  The
        # trainer applies the penalty's known gradient so the objective is
        # called exactly once per local step, as a real runner does.
        self.objective_gradient = objective_gradient

    @property
    def client(self) -> FederatedClient:
        return self._client

    def train(self, objective=None) -> LocalTrainingResult:
        weight = np.array([0.0], dtype=np.float64)
        loss_value = 0.0
        for _ in range(self.steps):
            loss = (weight - self.target) ** 2
            if objective is not None:
                loss = objective({"w": weight}, self.global_parameters, loss)
            gradient = 2.0 * (weight - self.target)
            if self.objective_gradient is not None:
                gradient = gradient + np.asarray(self.objective_gradient(weight))
            weight = weight - self.learning_rate * gradient
            loss_value = float(np.asarray(loss).reshape(-1)[0])
        return LocalTrainingResult(
            parameters={"w": weight},
            samples=self.samples,
            metrics={"loss": loss_value},
        )


def run_client(
    pair,
    trainer: Trainer,
    state,
    config: dict[str, object] | None = None,
) -> ClientUpdate:
    """Compose both halves exactly as the client and server do."""
    server, client = pair
    per_client = dict(config or {})
    per_client.setdefault("client_name", trainer.client.name)
    per_client.setdefault("local_learning_rate", trainer.learning_rate)
    context = server.client_context(state, trainer.client)
    session = client.start(context, trainer.global_parameters, per_client)
    result = trainer.train(session.objective)
    return client.finish(session, result, context, trainer.global_parameters, per_client)


def test_all_algorithms_expose_both_halves() -> None:
    for name, parameters in (
        ("fedavg", {}),
        ("fedprox", {"mu": 0.1}),
        ("fedopt", {"server_optimizer": "adam"}),
        ("scaffold", {"scaffold_server_lr": 0.5}),
    ):
        server, client = create_strategy(name, parameters)
        assert isinstance(server, ServerStrategy)
        assert isinstance(client, ClientStrategy)


def test_federated_client_accepts_a_split_path_without_storing_it() -> None:
    client = FederatedClient("client-a", "/tmp/a.json")

    assert client.name == "client-a"
    assert not hasattr(client, "split_file")


def test_strategy_state_round_trips_through_save_and_load() -> None:
    for name, parameters in (
        ("fedavg", {}),
        ("fedprox", {"mu": 0.25}),
        ("fedopt", {}),
        ("scaffold", {}),
    ):
        server, _client = create_strategy(name, parameters)
        state = {"round": 2, "control_variate": np.array([0.5, -1.0])}
        payload = server.save_state(state)
        assert payload is not state
        assert payload["round"] == 2
        np.testing.assert_array_equal(payload["control_variate"], state["control_variate"])
        restored = server.load_state(payload)
        assert restored is not payload
        np.testing.assert_array_equal(restored["control_variate"], state["control_variate"])


def test_fedavg_is_the_sample_weighted_mean() -> None:
    server, _client = create_strategy("fedavg", {})
    updates = [
        ClientUpdate(
            client="client-1",
            parameters={"weight": np.array([0.0]), "bias": np.array([2.0])},
            samples=1,
        ),
        ClientUpdate(
            client="client-2",
            parameters={"weight": np.array([4.0]), "bias": np.array([6.0])},
            samples=3,
        ),
    ]

    result = server.aggregate(updates, {}, {})

    np.testing.assert_allclose(result.parameters["weight"], np.array([3.0]))
    np.testing.assert_allclose(result.parameters["bias"], np.array([5.0]))
    assert result.state == {}


def test_fedprox_pulls_toward_the_global_model_and_mu_zero_is_fedavg() -> None:
    fedavg_server, fedavg_client = create_strategy("fedavg", {})
    prox_server, prox_client = create_strategy("fedprox", {"mu": 1.0})
    neutral_server, neutral_client = create_strategy("fedprox", {"mu": 0.0})

    def proximal_gradient(weight):
        return weight  # mu * (w - 0)

    fedavg = run_client((fedavg_server, fedavg_client), Trainer("client-a", target=1.0), {})
    fedprox = run_client(
        (prox_server, prox_client),
        Trainer("client-a", target=1.0, objective_gradient=proximal_gradient),
        {},
    )
    neutral = run_client((neutral_server, neutral_client), Trainer("client-a", target=1.0), {})

    assert abs(float(fedprox.parameters["w"][0])) < abs(float(fedavg.parameters["w"][0]))
    np.testing.assert_allclose(neutral.parameters["w"], fedavg.parameters["w"])


def test_fedopt_server_optimizer_step_matches_the_scalar_reference() -> None:
    import math

    clients = [
        FederatedClient(name="client-1"),
        FederatedClient(name="client-2"),
    ]

    def update(value: float) -> ClientUpdate:
        return ClientUpdate(
            client="client-1",
            parameters={"w": np.array([value])},
            samples=1,
        )

    def reference(optimizer: str) -> float:
        beta1, beta2, tau, learning_rate = 0.9, 0.99, 0.01, 0.1
        base = 0.0
        moment = 0.0
        velocity = 0.0
        for step, target in enumerate((2.0, 0.2), start=1):
            gradient = base - target
            if optimizer == "sgd":
                moment = beta1 * moment + gradient
                base = base - learning_rate * moment
                continue
            moment = beta1 * moment + (1.0 - beta1) * gradient
            squared = gradient * gradient
            if optimizer == "adam":
                velocity = beta2 * velocity + (1.0 - beta2) * squared
                velocity_hat = velocity / (1.0 - beta2**step)
            elif optimizer == "yogi":
                direction = 0.0 if squared == velocity else math.copysign(1.0, squared - velocity)
                velocity = velocity + (1.0 - beta2) * direction * squared
                velocity_hat = velocity / (1.0 - beta2**step)
            else:
                velocity = velocity + squared
                velocity_hat = velocity
            moment_hat = moment / (1.0 - beta1**step)
            base = base - learning_rate * (moment_hat / (math.sqrt(max(velocity_hat, 0.0)) + tau))
        return base

    for optimizer in ("adam", "sgd", "yogi", "adagrad"):
        server, _client = create_strategy(
            "fedopt",
            {
                "server_optimizer": optimizer,
                "server_lr": 0.1,
                "server_beta1": 0.9,
                "server_beta2": 0.99,
                "server_tau": 0.01,
            },
        )
        state = server.initialize({"w": np.array([0.0])}, clients, {})
        for target in (2.0, 0.2):
            result = server.aggregate([update(target)], state, {})
            state = result.state
        np.testing.assert_allclose(
            result.parameters["w"],
            np.array([reference(optimizer)]),
            rtol=1e-6,
            atol=1e-8,
        )


def test_fedopt_state_round_trips() -> None:
    server, _client = create_strategy(
        "fedopt",
        {"server_optimizer": "adam", "server_lr": 0.1, "server_beta2": 0.99, "server_tau": 0.01},
    )
    state = server.initialize({"w": np.array([0.0])}, [], {})
    result = server.aggregate([ClientUpdate("client-1", {"w": np.array([2.0])}, 1)], state, {})
    payload = server.save_state(result.state)
    restored = server.load_state(payload)

    assert payload is not result.state
    assert payload["t"] == 1
    assert restored["t"] == 1
    np.testing.assert_allclose(restored["m"]["w"], np.array([-0.2]))
    np.testing.assert_allclose(restored["v"]["w"], np.array([0.04]))
    np.testing.assert_allclose(restored["parameters"]["w"], result.parameters["w"])

    next_result = server.aggregate(
        [ClientUpdate("client-1", {"w": np.array([0.2])}, 1)], restored, {}
    )
    assert restored["t"] == 1
    assert payload["t"] == 1
    assert next_result.state["t"] == 2


def test_scaffold_client_context_contains_no_other_clients_control_variate() -> None:
    server, _client = create_strategy("scaffold", {"scaffold_server_lr": 0.5})
    clients = [
        FederatedClient("client-a"),
        FederatedClient("client-b"),
    ]
    state = dict(server.initialize({"w": np.array([0.0])}, clients, {}))
    state["client_controls"] = {
        "client-a": {"w": np.array([1.0])},
        "client-b": {"w": np.array([9.0])},
    }

    context = server.client_context(state, clients[0])

    assert set(context) == {"server_control", "client_control"}
    np.testing.assert_array_equal(context["client_control"]["w"], np.array([1.0]))
    assert str(context) != ""
    # The other client's variate never appears in the payload.
    assert b"9.0" not in repr(context).encode()
    # Client-side mutations cannot leak back into the server state.
    context["client_control"]["w"][0] = 42.0
    np.testing.assert_array_equal(state["client_controls"]["client-a"]["w"], np.array([1.0]))


def test_scaffold_start_and_finish_reproduce_the_hand_computation() -> None:
    pair = create_strategy("scaffold", {"scaffold_server_lr": 0.5})
    server, client = pair
    clients = [
        FederatedClient("client-a"),
        FederatedClient("client-b"),
    ]
    state = server.initialize({"w": np.array([0.0])}, clients, {})

    uncorrected = run_client(pair, Trainer("client-a", target=1.0), state)
    np.testing.assert_allclose(uncorrected.parameters["w"], np.array([0.488]), rtol=1e-6)

    state_with_control = dict(state)
    state_with_control["server_control"] = {"w": np.array([0.2])}
    corrected = run_client(
        pair,
        Trainer("client-a", target=1.0, objective_gradient=lambda weight: 0.2),
        state_with_control,
    )
    np.testing.assert_allclose(corrected.parameters["w"], np.array([0.4392]), rtol=1e-6)
    np.testing.assert_allclose(
        corrected.state["client_control"]["w"], np.array([-1.664]), rtol=1e-6
    )

    first = run_client(pair, Trainer("client-a", target=1.0), state)
    second = run_client(pair, Trainer("client-b", target=3.0), state)
    aggregated = server.aggregate([first, second], state, {})
    np.testing.assert_allclose(aggregated.parameters["w"], np.array([0.488]), rtol=1e-6)
    np.testing.assert_allclose(
        aggregated.state["server_control"]["w"], np.array([-3.2533333]), rtol=1e-6
    )
    assert set(aggregated.state["client_controls"]) == {"client-a", "client-b"}
    np.testing.assert_allclose(
        aggregated.state["client_controls"]["client-a"]["w"],
        np.array([-1.6266667]),
        rtol=1e-6,
    )
    np.testing.assert_allclose(
        aggregated.state["client_controls"]["client-b"]["w"], np.array([-4.88]), rtol=1e-6
    )

    payload = server.save_state(aggregated.state)
    restored = server.load_state(payload)
    assert payload is not aggregated.state
    np.testing.assert_allclose(restored["server_control"]["w"], np.array([-3.2533333]), rtol=1e-6)

    second_round = server.aggregate(
        [
            run_client(pair, Trainer("client-a", target=1.0), restored),
            run_client(pair, Trainer("client-b", target=3.0), restored),
        ],
        restored,
        {},
    )
    assert float(np.abs(second_round.state["server_control"]["w"]).sum()) > 0


def test_fedprox_signature_uses_the_client_name_from_config() -> None:
    pair = create_strategy("fedprox", {"mu": 0.1})
    update = run_client(pair, Trainer("client-a", target=1.0), {})
    assert update.client == "client-a"


def test_invalid_strategy_parameters_are_rejected() -> None:
    for name, parameters in (
        ("unknown", {}),
        ("fedprox", {}),
        ("fedprox", {"mu": -1}),
        ("fedprox", {"mu": float("nan")}),
        ("fedprox", {"unknown": 1}),
        ("fedopt", {"server_optimizer": "rmsprop"}),
        ("fedopt", {"server_optimizer": 1}),
        ("fedopt", {"server_lr": 0}),
        ("fedopt", {"server_lr": float("inf")}),
        ("fedopt", {"server_beta1": 1.0}),
        ("fedopt", {"server_beta2": -0.1}),
        ("fedopt", {"server_tau": 0}),
        ("scaffold", {"scaffold_server_lr": 0}),
        ("scaffold", {"scaffold_server_lr": float("nan")}),
    ):
        with pytest.raises(ValueError):
            create_strategy(name, parameters)


def test_local_session_carries_an_optional_objective() -> None:
    assert LocalSession().objective is None
    pair = create_strategy("fedprox", {"mu": 0.5})
    server, client = pair
    state = server.initialize({"w": np.array([0.0])}, [], {})
    context = server.client_context(state, FederatedClient("client-a"))
    session = client.start(context, {"w": np.array([0.0])}, CONFIG)
    assert session.objective is not None

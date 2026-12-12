"""Strategy mathematics that needs torch, exercised in the training interpreter.

The test interpreter has no torch, so each check runs as a short script in the
training interpreter, the way the other acceptance tests launch real training.
The checks that need no tensors live in tests/unit/test_federated_strategies.py.
"""

from __future__ import annotations

import os
import subprocess
import textwrap
from pathlib import Path

import pytest

from batteryland.app.config import DEFAULT_TRAINING_PYTHON

ROOT = Path(__file__).resolve().parents[2]
pytestmark = pytest.mark.training

COMMON = '''
import torch

from batteryland_federated.contract import (
    ClientUpdate,
    FederatedClient,
    LocalTrainingResult,
)
from batteryland_federated.strategies.registry import create_strategy


class Trainer:
    """A one-parameter local trainer that applies a strategy's objective."""

    def __init__(self, name, target, *, start=0.0, steps=3, learning_rate=0.1, samples=4):
        self._client = FederatedClient(name=name, split_file="/tmp/split.json")
        self.global_parameters = {"w": torch.tensor([start])}
        self.target = target
        self.start = start
        self.steps = steps
        self.learning_rate = learning_rate
        self.samples = samples

    @property
    def client(self):
        return self._client

    def train(self, objective=None):
        weight = torch.tensor([self.start], requires_grad=True)
        optimizer = torch.optim.SGD([weight], lr=self.learning_rate)
        loss_value = 0.0
        for _ in range(self.steps):
            optimizer.zero_grad()
            loss = (weight - self.target) ** 2
            if objective is not None:
                loss = objective({"w": weight}, self.global_parameters, loss)
            loss.backward()
            optimizer.step()
            loss_value = float(loss.detach())
        return LocalTrainingResult(
            parameters={"w": weight.detach().clone()},
            samples=self.samples,
            metrics={"loss": loss_value},
        )


def run_client(pair, trainer, state, config=None):
    """Compose the two strategy halves exactly as the runner and server do."""
    server, client = pair
    per_client = dict(config or {})
    per_client.setdefault("client_name", trainer.client.name)
    per_client.setdefault("local_learning_rate", trainer.learning_rate)
    context = server.client_context(state, trainer.client)
    session = client.start(context, trainer.global_parameters, per_client)
    result = trainer.train(session.objective)
    return client.finish(session, result, context, trainer.global_parameters, per_client)
'''

CHECKS = {
    "fedavg_is_the_sample_weighted_mean": """
server, _client = create_strategy("fedavg", {})
updates = [
    ClientUpdate(
        client="client-1",
        parameters={"weight": torch.tensor([0.0]), "bias": torch.tensor([2.0])},
        samples=1,
    ),
    ClientUpdate(
        client="client-2",
        parameters={"weight": torch.tensor([4.0]), "bias": torch.tensor([6.0])},
        samples=3,
    ),
]

result = server.aggregate(updates, {}, {})

torch.testing.assert_close(result.parameters["weight"], torch.tensor([3.0]))
torch.testing.assert_close(result.parameters["bias"], torch.tensor([5.0]))
assert result.state == {}
""",
    "fedprox_pulls_toward_the_global_model_and_mu_zero_is_fedavg": """
fedavg = run_client(create_strategy("fedavg", {}), Trainer("client", target=1.0), {})
fedprox = run_client(
    create_strategy("fedprox", {"mu": 1.0}), Trainer("client", target=1.0), {}
)
neutral = run_client(
    create_strategy("fedprox", {"mu": 0.0}), Trainer("client", target=1.0), {}
)

assert abs(float(fedprox.parameters["w"])) < abs(float(fedavg.parameters["w"]))
torch.testing.assert_close(neutral.parameters["w"], fedavg.parameters["w"])
""",
    "fedopt_server_optimizer_step_matches_the_scalar_reference": """
import math

clients = [
    FederatedClient(name="client-1", split_file="/tmp/1.json"),
    FederatedClient(name="client-2", split_file="/tmp/2.json"),
]


def update(value, samples=1):
    return ClientUpdate(
        client="client-1",
        parameters={"w": torch.tensor([value])},
        samples=samples,
    )


def reference(optimizer):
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
            direction = (
                0.0 if squared == velocity else math.copysign(1.0, squared - velocity)
            )
            velocity = velocity + (1.0 - beta2) * direction * squared
            velocity_hat = velocity / (1.0 - beta2**step)
        else:
            velocity = velocity + squared
            velocity_hat = velocity
        moment_hat = moment / (1.0 - beta1**step)
        base = base - learning_rate * (
            moment_hat / (math.sqrt(max(velocity_hat, 0.0)) + tau)
        )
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
    state = server.initialize({"w": torch.tensor([0.0])}, clients, {})
    for target in (2.0, 0.2):
        result = server.aggregate([update(target)], state, {})
        state = result.state
    torch.testing.assert_close(
        result.parameters["w"],
        torch.tensor([reference(optimizer)]),
        rtol=1e-5,
        atol=1e-6,
    )
""",
    "fedopt_state_round_trips": """
server, _client = create_strategy(
    "fedopt",
    {"server_optimizer": "adam", "server_lr": 0.1, "server_beta2": 0.99, "server_tau": 0.01},
)
state = server.initialize({"w": torch.tensor([0.0])}, [], {})
result = server.aggregate(
    [ClientUpdate("client-1", {"w": torch.tensor([2.0])}, 1)], state, {}
)
payload = server.save_state(result.state)
restored = server.load_state(payload)

assert payload is not result.state
assert payload["t"] == 1
assert restored["t"] == 1
torch.testing.assert_close(restored["m"]["w"], torch.tensor([-0.2]))
torch.testing.assert_close(restored["v"]["w"], torch.tensor([0.04]))
torch.testing.assert_close(restored["parameters"]["w"], result.parameters["w"])

next_result = server.aggregate(
    [ClientUpdate("client-1", {"w": torch.tensor([0.2])}, 1)], restored, {}
)
assert restored["t"] == 1
assert payload["t"] == 1
assert next_result.state["t"] == 2
""",
    "scaffold_correction_and_aggregation_follow_the_hand_computation": """
clients = [
    FederatedClient("client-a", "/tmp/a.json"),
    FederatedClient("client-b", "/tmp/b.json"),
]
pair = create_strategy("scaffold", {"scaffold_server_lr": 0.5})
server, _client = pair
state = server.initialize({"w": torch.tensor([0.0])}, clients, {})

uncorrected = run_client(pair, Trainer("client-a", target=1.0), state)
torch.testing.assert_close(
    uncorrected.parameters["w"], torch.tensor([0.488]), rtol=1e-5, atol=1e-6
)

state_with_control = dict(state)
state_with_control["server_control"] = {"w": torch.tensor([0.2])}
corrected = run_client(pair, Trainer("client-a", target=1.0), state_with_control)
torch.testing.assert_close(
    corrected.parameters["w"], torch.tensor([0.4392]), rtol=1e-5, atol=1e-6
)
torch.testing.assert_close(
    corrected.state["client_control"]["w"], torch.tensor([-1.664]), rtol=1e-5, atol=1e-6
)

first = run_client(pair, Trainer("client-a", target=1.0), state)
second = run_client(pair, Trainer("client-b", target=3.0), state)
aggregated = server.aggregate([first, second], state, {})
torch.testing.assert_close(
    aggregated.parameters["w"], torch.tensor([0.488]), rtol=1e-5, atol=1e-6
)
torch.testing.assert_close(
    aggregated.state["server_control"]["w"],
    torch.tensor([-3.2533333]),
    rtol=1e-5,
    atol=1e-6,
)
assert set(aggregated.state["client_controls"]) == {"client-a", "client-b"}
torch.testing.assert_close(
    aggregated.state["client_controls"]["client-a"]["w"],
    torch.tensor([-1.6266667]),
    rtol=1e-5,
    atol=1e-6,
)

payload = server.save_state(aggregated.state)
restored = server.load_state(payload)
assert payload is not aggregated.state
torch.testing.assert_close(
    restored["server_control"]["w"], torch.tensor([-3.2533333]), rtol=1e-5, atol=1e-6
)
torch.testing.assert_close(
    restored["client_controls"]["client-b"]["w"],
    torch.tensor([-4.88]),
    rtol=1e-5,
    atol=1e-6,
)

second_round = server.aggregate(
    [
        run_client(pair, Trainer("client-a", target=1.0), restored),
        run_client(pair, Trainer("client-b", target=3.0), restored),
    ],
    restored,
    {},
)
assert float(second_round.state["server_control"]["w"].abs().sum()) > 0
""",
    "fedopt_and_scaffold_reject_invalid_parameters": """
def rejected(call):
    try:
        call()
    except ValueError:
        return
    raise AssertionError("invalid parameters were accepted")


for parameters in (
    {"server_optimizer": "rmsprop"},
    {"server_optimizer": 1},
    {"server_lr": 0},
    {"server_lr": float("inf")},
    {"server_beta1": 1.0},
    {"server_beta2": -0.1},
    {"server_tau": 0},
):
    rejected(lambda parameters=parameters: create_strategy("fedopt", parameters))
for value in (0, -0.5, float("nan"), float("inf")):
    rejected(lambda value=value: create_strategy("scaffold", {"scaffold_server_lr": value}))
""",
}


def run_check(check: str) -> subprocess.CompletedProcess[str]:
    if not DEFAULT_TRAINING_PYTHON.is_file():
        pytest.skip("Strategy checks need the training runtime")
    script = "\n\n".join(
        part.strip() for part in (textwrap.dedent(COMMON), textwrap.dedent(CHECKS[check]))
    )
    return subprocess.run(
        [str(DEFAULT_TRAINING_PYTHON), "-c", script],
        cwd=ROOT,
        env=os.environ | {"PYTHONPATH": str(ROOT / "src"), "PYTHONDONTWRITEBYTECODE": "1"},
        capture_output=True,
        text=True,
        timeout=300,
    )


@pytest.mark.parametrize("check", sorted(CHECKS))
def test_strategy_mathematics(check: str) -> None:
    completed = run_check(check)

    assert completed.returncode == 0, completed.stderr[-4000:]

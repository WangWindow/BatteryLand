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

from batteryland.config import DEFAULT_TRAINING_PYTHON

ROOT = Path(__file__).resolve().parents[2]
pytestmark = pytest.mark.training

COMMON = '''
import torch

from batteryland.provider.federated import (
    ClientUpdate,
    FederatedClient,
    LocalObjective,
    LocalTrainingResult,
)
from batteryland.providers.deeplatform.federated.fedavg import FedAvg
from batteryland.providers.deeplatform.federated.fedprox import FedProx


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
'''

CHECKS = {
    "fedavg_is_the_sample_weighted_mean": """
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

result = FedAvg().aggregate(updates, {}, {})

torch.testing.assert_close(result.parameters["weight"], torch.tensor([3.0]))
torch.testing.assert_close(result.parameters["bias"], torch.tensor([5.0]))
assert result.state == {}
""",
    "fedprox_pulls_toward_the_global_model_and_mu_zero_is_fedavg": """
fedavg = FedAvg().client_update(Trainer("client", target=1.0), {}, {})
fedprox = FedProx(mu=1.0).client_update(Trainer("client", target=1.0), {}, {})
neutral = FedProx(mu=0.0).client_update(Trainer("client", target=1.0), {}, {})

assert abs(float(fedprox.parameters["w"])) < abs(float(fedavg.parameters["w"]))
torch.testing.assert_close(neutral.parameters["w"], fedavg.parameters["w"])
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

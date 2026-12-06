"""FedOpt: server-side optimizers over client pseudo-gradients.

The server treats the round-start global parameters as its iterate and the
sample-weighted average of the clients' finished parameters as the target.
Their difference ``w_start - w_avg`` is the pseudo-gradient; one server
optimizer step then produces the next global parameters.  The optimizer
buffers live in the opaque strategy state, so a future resume can restore the
same trajectory.
"""

from __future__ import annotations

import math
from collections.abc import Callable, Mapping, Sequence
from copy import deepcopy
from typing import Any

from batteryland.provider.federated import (
    AggregateResult,
    ClientUpdate,
    FederatedClient,
    LocalTrainer,
    Parameters,
    Record,
    StrategyState,
)
from batteryland.providers.deeplatform.federated.fedavg import FedAvg, weighted_average

_SERVER_OPTIMIZERS = ("adam", "sgd", "yogi", "adagrad")


def _number(value: object, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"FedOpt {label} must be a number")
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"FedOpt {label} must be finite")
    return result


def _positive(value: object, label: str) -> float:
    result = _number(value, label)
    if result <= 0:
        raise ValueError(f"FedOpt {label} must be positive")
    return result


def _fraction(value: object, label: str) -> float:
    result = _number(value, label)
    if result < 0 or result >= 1:
        raise ValueError(f"FedOpt {label} must be in [0, 1)")
    return result


def _clone(parameters: Parameters) -> dict[str, Any]:
    """Return a detached CPU clone of a parameter mapping."""
    return {name: value.detach().cpu().clone() for name, value in parameters.items()}


def _initial_buffers(parameters: Parameters) -> dict[str, Any]:
    return {
        name: value.detach().cpu().new_zeros(value.shape)
        for name, value in parameters.items()
        if value.is_floating_point()
    }


def _same_shape(left: Any, right: Any) -> bool:
    shape = getattr(left, "shape", None)
    return shape is not None and tuple(shape) == tuple(right.shape)


class FedOpt:
    """FedAvg as the local step plus a server optimizer over pseudo-gradients.

    Supported ``server_optimizer`` values mirror the reference implementation:
    ``adam``, ``yogi`` and ``adagrad``.  ``sgd`` is the requested
    SGD-with-momentum extension; ``server_beta1`` is its momentum coefficient.
    """

    def __init__(
        self,
        server_optimizer: str = "yogi",
        server_lr: float = 0.01,
        server_beta1: float = 0.9,
        server_beta2: float = 0.99,
        server_tau: float = 0.01,
    ) -> None:
        if not isinstance(server_optimizer, str):
            raise ValueError("FedOpt server_optimizer must be a string")
        optimizer = server_optimizer.strip().casefold()
        if optimizer not in _SERVER_OPTIMIZERS:
            raise ValueError(
                "FedOpt server_optimizer must be one of "
                + ", ".join(repr(name) for name in _SERVER_OPTIMIZERS)
            )
        self.server_optimizer = optimizer
        self.server_lr = _positive(server_lr, "server_lr")
        self.server_beta1 = _fraction(server_beta1, "server_beta1")
        self.server_beta2 = _fraction(server_beta2, "server_beta2")
        self.server_tau = _positive(server_tau, "server_tau")

    def initialize(
        self,
        parameters: Parameters,
        clients: Sequence[FederatedClient],
        config: Record,
    ) -> StrategyState:
        return {
            "parameters": _clone(parameters),
            "t": 0,
            "m": _initial_buffers(parameters),
            "v": _initial_buffers(parameters),
        }

    def client_update(
        self,
        training: LocalTrainer,
        state: StrategyState,
        config: Record,
    ) -> ClientUpdate:
        # FedOpt's local step is ordinary FedAvg; the algorithm lives on the server.
        return FedAvg().client_update(training, state, config)

    def aggregate(
        self,
        updates: Sequence[ClientUpdate],
        state: StrategyState,
        config: Record,
    ) -> AggregateResult:
        base = state.get("parameters")
        if not isinstance(base, Mapping):
            raise ValueError("FedOpt state is missing the round-start global parameters")
        averaged = weighted_average(updates)
        missing = sorted(set(base) - set(averaged))
        if missing:
            raise ValueError(
                f"FedOpt client parameter names differ from the global model; missing={missing}"
            )

        step = int(state.get("t", 0)) + 1
        moment = dict(state.get("m") or {})
        velocity = dict(state.get("v") or {})
        next_parameters: dict[str, Any] = {}

        for name, base_value in base.items():
            target = averaged[name]
            if not base_value.is_floating_point():
                next_parameters[name] = target.detach().to(dtype=base_value.dtype)
                continue
            base_value = base_value.detach().cpu()
            target = target.detach().cpu()
            gradient = base_value - target
            current_m = moment.get(name)
            if current_m is None or not _same_shape(current_m, base_value):
                current_m = base_value.new_zeros(base_value.shape)
            current_v = velocity.get(name)
            if current_v is None or not _same_shape(current_v, base_value):
                current_v = base_value.new_zeros(base_value.shape)

            if self.server_optimizer == "sgd":
                # PyTorch-style heavy-ball momentum: m <- beta1 * m + g, step = m.
                current_m = self.server_beta1 * current_m + gradient
                update = current_m
            else:
                current_m = self.server_beta1 * current_m + (1.0 - self.server_beta1) * gradient
                squared = gradient * gradient
                if self.server_optimizer == "adam":
                    current_v = self.server_beta2 * current_v + (1.0 - self.server_beta2) * squared
                    velocity_hat = current_v / (1.0 - self.server_beta2**step)
                elif self.server_optimizer == "yogi":
                    current_v = current_v + (1.0 - self.server_beta2) * (
                        (squared - current_v).sign() * squared
                    )
                    velocity_hat = current_v / (1.0 - self.server_beta2**step)
                else:  # adagrad
                    current_v = current_v + squared
                    velocity_hat = current_v
                momentum_hat = current_m / (1.0 - self.server_beta1**step)
                denominator = velocity_hat.clamp(min=0.0).sqrt() + self.server_tau
                denominator = denominator.where(denominator.isfinite(), self.server_tau)
                update = (momentum_hat / denominator).nan_to_num(nan=0.0, posinf=0.0, neginf=0.0)

            next_value = base_value - self.server_lr * update
            next_parameters[name] = next_value.where(next_value.isfinite(), base_value)
            moment[name] = current_m
            velocity[name] = current_v

        return AggregateResult(
            parameters=next_parameters,
            state={
                "parameters": _clone(next_parameters),
                "t": step,
                "m": moment,
                "v": velocity,
            },
        )

    def evaluate(
        self,
        parameters: Parameters,
        stage: str,
        evaluate: Callable[[Parameters], Record],
        config: Record,
    ) -> Record:
        return evaluate(parameters)

    def save_state(self, state: StrategyState) -> Record:
        return deepcopy(dict(state))

    def load_state(self, payload: Record) -> StrategyState:
        return deepcopy(dict(payload))

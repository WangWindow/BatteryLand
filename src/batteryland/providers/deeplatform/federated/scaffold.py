"""SCAFFOLD: per-client control variates that correct client drift.

Each client keeps a control variate ``c_i`` and the server keeps ``c``.  The
local update is corrected every step with ``c - c_i`` in gradient space; here
the same correction is expressed as the linear loss term
``sum((c - c_i) * w)``, whose gradient is exactly ``c - c_i``.  After the
local steps the client reports its new variate, and the server moves ``c`` by
the mean of the clients' variate deltas.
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
from batteryland.providers.deeplatform.federated.fedavg import weighted_average


def _positive(value: object, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"SCAFFOLD {label} must be a number")
    result = float(value)
    if not math.isfinite(result) or result <= 0:
        raise ValueError(f"SCAFFOLD {label} must be a finite positive number")
    return result


def _clone(parameters: Parameters) -> dict[str, Any]:
    return {name: value.detach().cpu().clone() for name, value in parameters.items()}


def _zero_controls(parameters: Parameters) -> dict[str, Any]:
    """Zero variates for the floating-point entries of a state mapping."""
    return {
        name: value.detach().cpu().new_zeros(value.shape)
        for name, value in parameters.items()
        if value.is_floating_point()
    }


def _local_learning_rate(config: Record) -> float:
    """Read the local optimizer's nominal learning rate from the run config.

    The runner builds the optimizer from the experiment config, so this is the
    same value the reference implementation reads from ``args.learning_rate``.
    A scheduler may vary the actual step size; the variate denominator uses the
    nominal value, as the reference does with its fixed local learning rate.
    """
    direct = config.get("local_learning_rate")
    if direct is not None:
        return _positive(direct, "local learning rate")
    framework = config.get("framework")
    if not isinstance(framework, Mapping):
        raise ValueError(
            "SCAFFOLD needs the experiment framework config to read the local learning rate"
        )
    optimizers = framework.get("optimizers")
    specs = optimizers if isinstance(optimizers, list) else [optimizers]
    for spec in specs:
        if not isinstance(spec, Mapping):
            continue
        params = spec.get("params")
        if isinstance(params, Mapping) and "lr" in params:
            return _positive(params["lr"], "local learning rate (optimizers.params.lr)")
    raise ValueError("SCAFFOLD needs optimizers.params.lr in the experiment config")


class Scaffold:
    """SCAFFOLD with textbook client and server control variates."""

    def __init__(self, scaffold_server_lr: float = 1.0) -> None:
        self.server_lr = _positive(scaffold_server_lr, "scaffold_server_lr")

    def initialize(
        self,
        parameters: Parameters,
        clients: Sequence[FederatedClient],
        config: Record,
    ) -> StrategyState:
        names = [client.name for client in clients]
        if not names:
            raise ValueError("SCAFFOLD needs at least one client")
        if len(set(names)) != len(names):
            raise ValueError("SCAFFOLD client names must be unique")
        server_control = _zero_controls(parameters)
        return {
            "parameters": _clone(parameters),
            "server_control": server_control,
            "client_controls": {name: _clone(server_control) for name in names},
        }

    def client_update(
        self,
        training: LocalTrainer,
        state: StrategyState,
        config: Record,
    ) -> ClientUpdate:
        name = training.client.name
        server_control = state.get("server_control")
        if not isinstance(server_control, Mapping):
            raise ValueError("SCAFFOLD state is missing the server control variate")
        client_controls = state.get("client_controls")
        if not isinstance(client_controls, Mapping):
            raise ValueError("SCAFFOLD state is missing the client control variates")
        stored = client_controls.get(name)
        if isinstance(stored, Mapping):
            client_control = stored
        else:
            client_control = _zero_controls(training.global_parameters)
        local_learning_rate = _local_learning_rate(config)
        steps = 0
        original_loss = 0.0

        def correction(
            parameters: Parameters,
            global_parameters: Parameters,
            loss: Any,
        ) -> Any:
            nonlocal steps, original_loss
            steps += 1
            original_loss += float(loss.detach())
            adjustment: Any = None
            for key, value in parameters.items():
                server = server_control.get(key)
                client = client_control.get(key)
                if server is None or client is None:
                    continue
                difference = (server - client).to(device=value.device, dtype=value.dtype)
                term = (difference * value).sum()
                adjustment = term if adjustment is None else adjustment + term
            return loss if adjustment is None else loss + adjustment

        result = training.train(correction)
        global_parameters = {
            key: value.detach().cpu() for key, value in training.global_parameters.items()
        }
        next_control = _clone(client_control)
        if steps > 0:
            denominator = float(steps) * local_learning_rate
            for key, old_value in client_control.items():
                if key not in global_parameters or key not in result.parameters:
                    continue
                if not old_value.is_floating_point():
                    continue
                update = (global_parameters[key] - result.parameters[key]) / denominator
                next_control[key] = old_value - server_control[key] + update
        return ClientUpdate(
            client=name,
            parameters=result.parameters,
            samples=result.samples,
            metrics={**result.metrics, "loss": original_loss / steps} if steps else result.metrics,
            state={"client_control": next_control},
        )

    def aggregate(
        self,
        updates: Sequence[ClientUpdate],
        state: StrategyState,
        config: Record,
    ) -> AggregateResult:
        base = state.get("parameters")
        if not isinstance(base, Mapping):
            raise ValueError("SCAFFOLD state is missing the round-start global parameters")
        server_control = state.get("server_control")
        if not isinstance(server_control, Mapping):
            raise ValueError("SCAFFOLD state is missing the server control variate")
        client_controls = state.get("client_controls")
        if not isinstance(client_controls, Mapping) or not client_controls:
            raise ValueError("SCAFFOLD state is missing the client control variates")

        averaged = weighted_average(updates)
        missing = sorted(set(base) - set(averaged))
        if missing:
            raise ValueError(
                f"SCAFFOLD client parameter names differ from the global model; missing={missing}"
            )

        next_parameters: dict[str, Any] = {}
        for key, base_value in base.items():
            target = averaged[key]
            if base_value.is_floating_point():
                base_value = base_value.detach().cpu()
                next_parameters[key] = base_value + self.server_lr * (
                    target.detach().cpu() - base_value
                )
            else:
                next_parameters[key] = target.detach().to(dtype=base_value.dtype)

        accumulators = {
            key: value.detach().cpu().new_zeros(value.shape)
            for key, value in server_control.items()
        }
        next_client_controls = dict(client_controls)
        for update in updates:
            reported = update.state.get("client_control")
            if not isinstance(reported, Mapping):
                raise ValueError(
                    f"SCAFFOLD client {update.client!r} did not report a control variate"
                )
            previous = client_controls.get(update.client)
            if not isinstance(previous, Mapping):
                previous = {
                    key: value.new_zeros(value.shape) for key, value in accumulators.items()
                }
            for key, accumulator in accumulators.items():
                if key not in reported or key not in previous:
                    continue
                accumulators[key] = accumulator + (
                    reported[key].detach().cpu() - previous[key].detach().cpu()
                )
            next_client_controls[update.client] = _clone(reported)

        client_count = float(len(client_controls))
        next_server_control = {
            key: value.detach().cpu() + accumulators[key] / client_count
            for key, value in server_control.items()
        }
        return AggregateResult(
            parameters=next_parameters,
            state={
                "parameters": _clone(next_parameters),
                "server_control": next_server_control,
                "client_controls": next_client_controls,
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

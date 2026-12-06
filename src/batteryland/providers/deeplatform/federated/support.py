"""Federated strategies the DeepPlatform plugin can run.

This module is imported by the backend's provider capability call, so it must
stay free of torch and of the training framework.  Strategy implementations are
loaded lazily by :func:`create_strategy` when the training interpreter starts a
federated run.
"""

from __future__ import annotations

from batteryland.provider.federated import (
    FederatedStrategy,
    FederatedStrategySupport,
    FederatedSupport,
    Record,
)
from batteryland.providers.deeplatform.federated.config import TASK_TYPE

RUNNER_IDENTITY = "deeplatform/federated-runner/v1"

FEDAVG_PARAMETERS: Record = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "title": "FedAvg parameters",
    "type": "object",
    "properties": {},
    "additionalProperties": False,
}

FEDPROX_PARAMETERS: Record = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "title": "FedProx parameters",
    "type": "object",
    "properties": {
        "mu": {
            "type": "number",
            "minimum": 0,
            "description": "Strength of the proximal term toward the round-start global model.",
        }
    },
    "required": ["mu"],
    "additionalProperties": False,
}

FEDOPT_PARAMETERS: Record = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "title": "FedOpt parameters",
    "type": "object",
    "properties": {
        "server_optimizer": {
            "type": "string",
            "enum": ["adam", "sgd", "yogi", "adagrad"],
            "description": (
                "Server optimizer over client pseudo-gradients; sgd uses "
                "server_beta1 as its momentum coefficient. Default: yogi."
            ),
        },
        "server_lr": {
            "type": "number",
            "exclusiveMinimum": 0,
            "description": "Server optimizer learning rate. Default: 0.01.",
        },
        "server_beta1": {
            "type": "number",
            "minimum": 0,
            "exclusiveMaximum": 1,
            "description": "First-moment decay (SGD momentum for sgd). Default: 0.9.",
        },
        "server_beta2": {
            "type": "number",
            "minimum": 0,
            "exclusiveMaximum": 1,
            "description": "Second-moment decay for adam and yogi. Default: 0.99.",
        },
        "server_tau": {
            "type": "number",
            "exclusiveMinimum": 0,
            "description": "Adam/Yogi/Adagrad denominator floor. Default: 0.01.",
        },
    },
    "additionalProperties": False,
}

SCAFFOLD_PARAMETERS: Record = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "title": "SCAFFOLD parameters",
    "type": "object",
    "properties": {
        "scaffold_server_lr": {
            "type": "number",
            "exclusiveMinimum": 0,
            "description": (
                "Server step size applied toward the client mean; 1 is plain "
                "sample-weighted averaging. Default: 1.0."
            ),
        }
    },
    "additionalProperties": False,
}

_STRATEGIES: tuple[FederatedStrategySupport, ...] = (
    FederatedStrategySupport(
        name="fedavg",
        parameters=FEDAVG_PARAMETERS,
        description="Sample-weighted Federated Averaging.",
    ),
    FederatedStrategySupport(
        name="fedprox",
        parameters=FEDPROX_PARAMETERS,
        description="FedAvg with a per-step proximal term controlled by mu.",
    ),
    FederatedStrategySupport(
        name="fedopt",
        parameters=FEDOPT_PARAMETERS,
        description=(
            "FedAvg local steps plus an Adam, SGD-with-momentum, Yogi or Adagrad "
            "server optimizer over client pseudo-gradients."
        ),
    ),
    FederatedStrategySupport(
        name="scaffold",
        parameters=SCAFFOLD_PARAMETERS,
        description=("SCAFFOLD with per-client control variates and a server control variate."),
    ),
)


def task_parameters() -> Record:
    """Describe the experiment config's ``task.params`` for the runner.

    The strategy's own parameters keep their per-strategy schema; this object
    only ties the strategy name, its opaque parameter object, the round count
    and the local epoch count together so an editor can render the form.
    """
    return {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "title": "BatteryLifeFederated parameters",
        "type": "object",
        "properties": {
            "strategy": {
                "type": "object",
                "properties": {
                    "name": {
                        "type": "string",
                        "enum": [strategy.name for strategy in _STRATEGIES],
                    },
                    "parameters": {
                        "type": "object",
                        "description": (
                            "Strategy parameters; validated against the selected strategy's schema."
                        ),
                    },
                },
                "required": ["name"],
                "additionalProperties": False,
            },
            "rounds": {
                "type": "integer",
                "minimum": 1,
                "description": "Federated rounds; one local epoch set per round.",
            },
            "local_epochs": {
                "type": "integer",
                "minimum": 1,
                "description": "Local training epochs each client runs per round.",
            },
        },
        "required": ["strategy", "rounds", "local_epochs"],
        "additionalProperties": False,
    }


def federated_support() -> FederatedSupport:
    """Return the plugin's federated capability without importing torch."""
    return FederatedSupport(
        runner=RUNNER_IDENTITY,
        strategies=_STRATEGIES,
        task_type=TASK_TYPE,
        parameters=task_parameters(),
    )


def create_strategy(name: str, parameters: Record) -> FederatedStrategy:
    """Build one strategy in the training interpreter.

    The plugin owns this lazy import so the backend can inspect support without
    a training environment.
    """
    if not isinstance(parameters, dict):
        raise ValueError("Federated strategy parameters must be an object")
    normalized = name.casefold()
    try:
        if normalized == "fedavg":
            from batteryland.providers.deeplatform.federated.fedavg import FedAvg

            return FedAvg(**parameters)
        if normalized == "fedprox":
            from batteryland.providers.deeplatform.federated.fedprox import FedProx

            return FedProx(**parameters)
        if normalized == "fedopt":
            from batteryland.providers.deeplatform.federated.fedopt import FedOpt

            return FedOpt(**parameters)
        if normalized == "scaffold":
            from batteryland.providers.deeplatform.federated.scaffold import Scaffold

            return Scaffold(**parameters)
    except TypeError as exc:
        raise ValueError(f"Invalid parameters for federated strategy {name!r}: {exc}") from exc
    raise ValueError(f"Unsupported federated strategy: {name!r}")

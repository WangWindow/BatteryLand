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
)


def federated_support() -> FederatedSupport:
    """Return the plugin's federated capability without importing torch."""
    return FederatedSupport(runner=RUNNER_IDENTITY, strategies=_STRATEGIES)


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
    except TypeError as exc:
        raise ValueError(f"Invalid parameters for federated strategy {name!r}: {exc}") from exc
    raise ValueError(f"Unsupported federated strategy: {name!r}")

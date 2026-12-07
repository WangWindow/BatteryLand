"""Federated capability the DeepPlatform plugin can run.

This module is imported by the backend's provider capability call, so it must
stay free of torch and of the training framework.  The strategy definitions
come from the standalone ``batteryland_federated`` client project; the legacy
in-process runner still composes both strategy halves until the separate
federated server project replaces it.
"""

from __future__ import annotations

from batteryland_federated.strategies.registry import STRATEGIES

from batteryland.provider.federated import (
    FederatedStrategySupport,
    FederatedSupport,
    Record,
)
from batteryland.providers.deeplatform.federated.config import TASK_TYPE

RUNNER_IDENTITY = "deeplatform/federated-runner/v1"

_STRATEGIES: tuple[FederatedStrategySupport, ...] = tuple(
    FederatedStrategySupport(
        name=strategy.name,
        parameters=strategy.parameters,
        description=strategy.description,
    )
    for strategy in STRATEGIES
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

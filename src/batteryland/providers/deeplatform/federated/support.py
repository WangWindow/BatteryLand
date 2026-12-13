"""Federated capability the DeepPlatform plugin can run.

This module is imported by the backend's provider capability call, so it must
stay free of torch and of the training framework.  The strategy definitions
come from the standalone ``batteryland_federated`` client project. The default
in-process runner uses both strategy halves; room clients use the client half.
"""

from __future__ import annotations

from batteryland.providers.deeplatform.federated.config import TASK_TYPE
from batteryland.providers.federated import (
    FederatedStrategySupport,
    FederatedSupport,
    Record,
)
from batteryland_federated.strategies.registry import STRATEGIES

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
    """Return the JSON Schema of the federated task's ``task.params``.

    The federated task takes no parameters: the strategy, the round count, the
    local epoch count and the expected client count live in the signed
    ``batteryland.federated`` envelope section.  The schema is therefore the
    empty object, and editors reject any key under ``task.params``.
    """
    return {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "title": f"{TASK_TYPE} parameters",
        "description": (
            "The federated task takes no parameters; the server room settings are "
            "declared in batteryland.federated."
        ),
        "type": "object",
        "properties": {},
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

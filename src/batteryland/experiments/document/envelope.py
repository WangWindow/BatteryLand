"""The complete BatteryLand experiment envelope as a JSON Schema.

The platform owns this declaration, not the training provider: the envelope
describes how an ordinary experiment names its dataset split and how a
federated experiment names the server room settings.  Editors consume it from
the federated task descriptor; validation and execution enforce the task-kind
rules.
"""

from __future__ import annotations

from typing import Any

from batteryland.experiments.training.federated import settings_schema


def envelope_schema() -> dict[str, Any]:
    """Return the JSON Schema of the optional top-level ``batteryland`` object."""
    federated = settings_schema()
    # The dialected document is a subschema here; editors take the dialect from
    # the envelope root.
    federated.pop("$schema", None)
    return {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "title": "BatteryLand experiment envelope",
        "description": (
            "Platform metadata embedded next to the native provider configuration. "
            "batteryland.split names the dataset of an ordinary experiment; "
            "batteryland.federated carries the server room settings of a federated "
            "experiment and is legal only on that task."
        ),
        "type": "object",
        "required": ["name"],
        "additionalProperties": False,
        "properties": {
            "name": {
                "type": "string",
                "minLength": 1,
                "maxLength": 200,
                "description": "Experiment name.",
            },
            "split": {
                "type": "object",
                "description": "The dataset split an ordinary experiment binds.",
                "required": ["id", "version"],
                "additionalProperties": False,
                "properties": {
                    "id": {"type": "string", "minLength": 1},
                    "version": {"type": "integer", "minimum": 1},
                },
            },
            "federated": federated,
            "checkpoint": {"type": "string", "minLength": 1},
        },
    }

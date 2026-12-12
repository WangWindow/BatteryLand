"""The complete BatteryLand experiment envelope as a JSON Schema.

The platform owns this declaration, not the training provider: the envelope
describes how an experiment names its dataset binds, including the federated
partition settings a provider must never need to know about.  Editors consume
it from the federated task descriptor.
"""

from __future__ import annotations

from typing import Any

from batteryland.datasets.federated.declaration import settings_schema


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
            "batteryland.federated is legal only on the federated training task."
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
                "description": "The base split in ordinary and federated experiments.",
                "required": ["id", "version"],
                "additionalProperties": False,
                "properties": {
                    "id": {"type": "string", "minLength": 1},
                    "version": {"type": "integer", "minimum": 1},
                },
            },
            "federated": federated,
            "federated_split": {
                "type": "string",
                "minLength": 1,
                "description": ("Legacy reference to a federated split created on its own page."),
            },
            "checkpoint": {"type": "string", "minLength": 1},
        },
        "oneOf": [
            {"required": ["split"]},
            {"required": ["federated_split"]},
        ],
        "allOf": [
            {
                "if": {"required": ["federated"]},
                "then": {"required": ["split"]},
            },
        ],
    }

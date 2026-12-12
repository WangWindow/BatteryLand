"""Environment scrubbing shared by provider child-process builders.

The API process may hold operator credentials for federated rooms and a
``PYTHONHOME`` that belongs to the API interpreter.  Neither should reach a
training or control child by inheritance.  Ambient environments are filtered
before an explicit override mapping is applied: the federated execution path
deliberately passes the server URL and operator token to the room controller
through an explicit mapping after this boundary.
"""

from __future__ import annotations

from collections.abc import Mapping

FEDERATED_SERVER_URL_ENV = "BATTERYLAND_FEDERATED_SERVER_URL"
FEDERATED_OPERATOR_TOKEN_ENV = "BATTERYLAND_FEDERATED_OPERATOR_TOKEN"
FEDERATED_JOIN_SECRET_ENV = "BATTERYLAND_FEDERATED_JOIN_SECRET"

FEDERATED_CREDENTIAL_VARIABLES = (
    FEDERATED_SERVER_URL_ENV,
    FEDERATED_OPERATOR_TOKEN_ENV,
    FEDERATED_JOIN_SECRET_ENV,
)

# Names TrainingRuntime.environment already refuses to inherit.  PYTHONHOME
# would point a training interpreter at the API process's prefix.
SCRUBBED_CHILD_VARIABLES = (*FEDERATED_CREDENTIAL_VARIABLES, "PYTHONHOME")


def scrub_environment(environment: Mapping[str, str]) -> dict[str, str]:
    """Return a copy of ``environment`` without credentials or interpreter overrides."""
    return {
        name: value for name, value in environment.items() if name not in SCRUBBED_CHILD_VARIABLES
    }


__all__ = [
    "FEDERATED_CREDENTIAL_VARIABLES",
    "FEDERATED_JOIN_SECRET_ENV",
    "FEDERATED_OPERATOR_TOKEN_ENV",
    "FEDERATED_SERVER_URL_ENV",
    "SCRUBBED_CHILD_VARIABLES",
    "scrub_environment",
]

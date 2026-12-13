"""Framework-agnostic federated provider capability for the platform core.

The federated algorithms and their runtime contract live in the
``batteryland_federated`` library of this repository, next to the server.  The
platform core only needs the provider's declared capability: which strategies
exist, their JSON parameter schemas and the runner identity.  This module
therefore imports no training framework and no strategy implementation.

``Record`` comes from :mod:`batteryland.common.types`, which imports nothing
outside the standard library.  That keeps this contract importable in the
training interpreter, which does not install the backend's SQLAlchemy
dependency.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol, runtime_checkable

from batteryland.common.types import Record


@runtime_checkable
class FederatedServer(Protocol):
    """What the provider needs from the platform's federated server process."""

    def connection(self) -> tuple[str, str] | None:
        """Return the server URL and operator token while the server is usable."""
        ...


@dataclass(frozen=True, slots=True)
class FederatedStrategySupport:
    """One strategy a provider can run, with its parameter schema.

    ``parameters`` is a JSON Schema object for the strategy parameter mapping
    (the ``parameters`` member of ``federated.json``), not a framework
    constructor schema.  The backend can validate and display it without
    importing the plugin's training environment.
    """

    name: str
    parameters: Record
    description: str = ""


@dataclass(frozen=True, slots=True)
class FederatedSupport:
    """A provider's federated capability.

    ``runner`` identifies the worker entry point and its protocol revision, for
    example ``deeplatform/federated-runner/v1``.  ``task_type`` is the provider
    task name the runner installs, and ``parameters`` is the JSON Schema of that
    task's ``params``; the federated task takes none, because the room settings
    travel in the experiment envelope.  A provider with no federated runner
    returns ``None`` from ``TrainingProvider.federated_support``.
    """

    runner: str
    strategies: tuple[FederatedStrategySupport, ...]
    task_type: str = ""
    parameters: Record = field(default_factory=dict)

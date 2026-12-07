"""Framework-agnostic federated provider capability for the platform core.

The federated algorithms and their runtime contract now live in the standalone
``batteryland_federated`` client project.  The platform core only needs the
provider's declared capability: which strategies exist, their JSON parameter
schemas and the runner identity.  This module therefore imports no training
framework and no strategy implementation.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

# A plain provider record.  The contract must stay importable in the training
# interpreter, which does not install the backend's SQLAlchemy dependency.
type Record = dict[str, Any]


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
    task's ``params`` (strategy, rounds and local epochs).  A provider with no
    federated runner returns ``None`` from ``TrainingProvider.federated_support``.
    """

    runner: str
    strategies: tuple[FederatedStrategySupport, ...]
    task_type: str = ""
    parameters: Record = field(default_factory=dict)

"""Framework-agnostic federated strategy contract and provider capability.

A federated run is still one training task on one machine.  The provider plugin
owns the experiment, the data factories, the model, the device and every result
file; a strategy only computes the algorithm.  Parameters and state are opaque
mappings of names to framework values (torch tensors in the DeepPlatform
plugin), so this module deliberately imports no training framework.  The core
can expose supported strategies without loading torch.

The local-training granularity matters: FedProx intervenes inside every local
step with a proximal term, and SCAFFOLD intervenes inside every local step with
a control-variate correction.  ``client_update`` therefore receives a
:class:`LocalTrainer` supplied by the runner.  The runner owns the step loop
(optimizer, scheduler, device, logging); the strategy supplies an optional
:class:`LocalObjective` whose value is backpropagated for every batch, then
turns the finished local result into a :class:`ClientUpdate`.  FedAvg returns
no objective, FedProx adds its term, and a future SCAFFOLD adds its correction
as a loss term.  FedOpt needs no local hook; its server optimizer buffers live
in the opaque state passed through ``aggregate``.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable

# A plain provider record.  The contract must stay importable in the training
# interpreter, which does not install the backend's SQLAlchemy dependency.
type Record = dict[str, Any]

# A mapping of parameter name to a framework tensor.  The contract never looks
# inside the values; the provider plugin decides how to move or serialise them.
type Parameters = Mapping[str, Any]
# Opaque strategy state.  The runner only hands it back to the same strategy.
type StrategyState = Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class FederatedClient:
    """One client of a federated run.

    ``split_file`` is the provider split document the runner must feed to its
    data factory.  It contains the client's own training members; the shared
    validation and test partitions are separate documents in the run config.
    """

    name: str
    split_file: str


@dataclass(frozen=True, slots=True)
class LocalTrainingResult:
    """What the runner returns after training one client locally."""

    parameters: Parameters
    samples: int
    metrics: Record


@dataclass(frozen=True, slots=True)
class ClientUpdate:
    """One client's finished local training, as the server sees it.

    ``parameters`` is the client's full local parameter mapping (not a delta),
    so an aggregator can choose between parameter averaging (FedAvg, FedProx)
    and pseudo-gradient aggregation (FedOpt).  ``state`` is this client's
    contribution to the strategy state; ``aggregate`` merges it.
    """

    client: str
    parameters: Parameters
    samples: int
    metrics: Record = field(default_factory=dict)
    state: StrategyState = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class AggregateResult:
    """The server's new global parameters and new strategy state."""

    parameters: Parameters
    state: StrategyState = field(default_factory=dict)


@runtime_checkable
class LocalObjective(Protocol):
    """A per-batch loss adjustment supplied by a strategy.

    The runner calls this with the current local parameters, the global
    parameters the round started from, and the ordinary batch loss.  The return
    value is the tensor the runner backpropagates, so gradients of the
    adjustment flow into the local parameters.
    """

    def __call__(
        self,
        parameters: Parameters,
        global_parameters: Parameters,
        loss: Any,
    ) -> Any: ...


@runtime_checkable
class LocalTrainer(Protocol):
    """Runner-provided local training for exactly one client and one round.

    The runner resets the model to ``global_parameters`` before ``train`` and
    returns CPU parameter mappings; a strategy never loads data or builds a
    model itself.
    """

    @property
    def client(self) -> FederatedClient:
        """The client being trained."""
        ...

    @property
    def global_parameters(self) -> Parameters:
        """The round-start global parameters, already placed for the device."""
        ...

    def train(self, objective: LocalObjective | None = None) -> LocalTrainingResult:
        """Run ``local_epochs`` locally and return the finished local result."""
        ...


@runtime_checkable
class FederatedStrategy(Protocol):
    """The five operations every federated algorithm implements.

    Implementations are plain plugin modules: no file, process, device or log
    handling.  ``initialize`` runs once before round one; ``client_update`` runs
    once per client per round; ``aggregate`` runs once per round on the server;
    ``evaluate`` wraps the runner's global evaluation; ``save_state`` and
    ``load_state`` round-trip the opaque state for a future resume.
    """

    def initialize(
        self,
        parameters: Parameters,
        clients: Sequence[FederatedClient],
        config: Record,
    ) -> StrategyState:
        """Return the algorithm state for a fresh run."""
        ...

    def client_update(
        self,
        training: LocalTrainer,
        state: StrategyState,
        config: Record,
    ) -> ClientUpdate:
        """Train one client locally and return its update, samples and state."""
        ...

    def aggregate(
        self,
        updates: Sequence[ClientUpdate],
        state: StrategyState,
        config: Record,
    ) -> AggregateResult:
        """Combine client updates on the server and advance the state.

        A pseudo-gradient or control-variate algorithm can keep the round-start
        global parameters in ``state`` (written by ``initialize`` and the
        previous ``aggregate``) and return the next copy here; the runner never
        inspects those values.
        """
        ...

    def evaluate(
        self,
        parameters: Parameters,
        stage: str,
        evaluate: Callable[[Parameters], Record],
        config: Record,
    ) -> Record:
        """Evaluate global parameters on ``stage`` via the runner's callback."""
        ...

    def save_state(self, state: StrategyState) -> Record:
        """Return a JSON-encodable payload for the opaque state."""
        ...

    def load_state(self, payload: Record) -> StrategyState:
        """Rebuild the opaque state from a payload produced by ``save_state``."""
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
    task's ``params`` (strategy, rounds and local epochs).  A provider with no
    federated runner returns ``None`` from ``TrainingProvider.federated_support``.
    """

    runner: str
    strategies: tuple[FederatedStrategySupport, ...]
    task_type: str = ""
    parameters: Record = field(default_factory=dict)

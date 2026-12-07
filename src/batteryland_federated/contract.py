"""Framework-agnostic federation contract used by this repository's client.

The federated server lives in the separate ``BatteryLand-server`` project.  This
repository runs on the user's device and owns the client side of the protocol:
it joins a room, trains local data, and uploads the resulting update.  The
contract deliberately imports no training framework.  Parameters and strategy
state are opaque mappings from names to framework values: NumPy arrays in a
plain client, torch tensors when the code runs in a training environment.

Algorithms are split into two independent halves:

* :class:`ClientStrategy` owns the local objective and the conversion of a
  finished local training result into the update the server receives.  This is
  the half this repository runs against a remote server.
* :class:`ServerStrategy` owns initialization, the per-client context slice and
  aggregation on the server.  It stays in this module as the written definition
  of what the client halves pair with, and the legacy in-process runner composes
  both halves until the separate server project replaces that runner.

Neither half may import the other's implementation.  The server hands each
client only the part of the state that client needs.  For SCAFFOLD that is the
server control variate and the client's own variate; another client's variate
never leaves the server.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Protocol, runtime_checkable

# A plain provider record: JSON-friendly values, or metrics returned by an
# evaluator.  The contract never interprets a record's contents.
type Record = dict[str, Any]

# A mapping of parameter name to a framework array.  Implementations duck-type
# ``shape``, ``dtype`` and arithmetic so the same code runs on NumPy and torch.
type Parameters = Mapping[str, Any]
# Opaque strategy state.  Only the strategy that produced it may inspect it.
type StrategyState = Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class FederatedClient:
    """One client of a federated run.

    ``split_file`` belongs to the legacy in-process runner; a remote client has
    no shared split file, so the field defaults to an empty string.
    """

    name: str
    split_file: str = ""


@dataclass(frozen=True, slots=True)
class LocalTrainingResult:
    """What a runner returns after training one client locally."""

    parameters: Parameters
    samples: int
    metrics: Record


@dataclass(frozen=True, slots=True)
class ClientUpdate:
    """One client's finished local training, as the server sees it.

    ``parameters`` is the client's full local parameter mapping (not a delta),
    so an aggregator can choose between parameter averaging (FedAvg, FedProx)
    and pseudo-gradient aggregation (FedOpt).  ``state`` is this client's
    contribution to the server strategy state, for example its next SCAFFOLD
    control variate.  ``client`` is filled from the authenticated identity by
    the server; the client strategy also receives it in ``config`` for the
    in-process runner.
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
    """A per-batch loss adjustment supplied by a client strategy.

    The runner calls this with the current local parameters, the round-start
    global parameters, and the ordinary batch loss.  The return value is what
    the runner backpropagates, so gradients of the adjustment flow into the
    local parameters.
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
        """Run the configured number of local epochs and return the result."""
        ...


@dataclass(slots=True)
class LocalSession:
    """Opaque per-client-per-round object created by ``ClientStrategy.start``.

    It carries the optional :class:`LocalObjective` the runner must apply and
    bookkeeping the strategy needs when the result comes back.  A runner must
    pass the same object to ``finish`` and must not inspect ``state``.
    """

    objective: LocalObjective | None = None
    state: dict[str, Any] = field(default_factory=dict)


@runtime_checkable
class ServerStrategy(Protocol):
    """The server half of one federated algorithm.

    ``initialize`` runs once, after all clients joined and before round one.
    ``client_context`` produces the slice a single client is allowed to see.
    ``aggregate`` runs once per round on the server.  The state round-trips
    through ``save_state`` / ``load_state`` for a future resume.
    """

    def initialize(
        self,
        parameters: Parameters,
        clients: Sequence[FederatedClient],
        config: Record,
    ) -> StrategyState:
        """Return the algorithm state for a fresh run."""
        ...

    def client_context(
        self,
        state: StrategyState,
        client: FederatedClient,
    ) -> StrategyState:
        """Return only the state slice the named client needs this round."""
        ...

    def aggregate(
        self,
        updates: Sequence[ClientUpdate],
        state: StrategyState,
        config: Record,
    ) -> AggregateResult:
        """Combine client updates and advance the server state."""
        ...

    def save_state(self, state: StrategyState) -> Record:
        """Return a deeply copied, JSON-encodable payload for the state."""
        ...

    def load_state(self, payload: Record) -> StrategyState:
        """Rebuild the opaque state from a payload produced by ``save_state``."""
        ...


@runtime_checkable
class ClientStrategy(Protocol):
    """The client half of one federated algorithm.

    ``start`` runs after the client downloaded the round's global parameters;
    its :class:`LocalSession` tells the runner what objective to apply.
    ``finish`` turns the finished local training into the upload the server
    aggregates.  ``config`` is the client's per-round configuration and carries
    at least ``client_name``; SCAFFOLD also reads the local learning rate there.
    """

    def start(
        self,
        context: StrategyState,
        global_parameters: Parameters,
        config: Record,
    ) -> LocalSession:
        """Prepare one local round for this client."""
        ...

    def finish(
        self,
        session: LocalSession,
        result: LocalTrainingResult,
        context: StrategyState,
        global_parameters: Parameters,
        config: Record,
    ) -> ClientUpdate:
        """Turn a finished local result into the update sent to the server."""
        ...

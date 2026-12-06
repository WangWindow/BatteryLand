"""Federated Averaging as a pure strategy over the provider contract."""

from __future__ import annotations

from collections.abc import Callable, Sequence

from batteryland.provider.federated import (
    AggregateResult,
    ClientUpdate,
    FederatedClient,
    LocalTrainer,
    Parameters,
    Record,
    StrategyState,
)


def weighted_average(updates: Sequence[ClientUpdate]) -> Parameters:
    """Return the sample-weighted mean of the clients' parameter mappings."""
    if not updates:
        raise ValueError("FedAvg needs at least one client update")
    total = sum(update.samples for update in updates)
    if total <= 0:
        raise ValueError("FedAvg needs a positive total sample count")
    names = list(updates[0].parameters)
    expected = set(names)
    for update in updates:
        if update.samples < 0:
            raise ValueError(f"Client {update.client!r} has a negative sample count")
        if set(update.parameters) != expected:
            missing = sorted(expected - set(update.parameters))
            extra = sorted(set(update.parameters) - expected)
            raise ValueError(
                f"Client {update.client!r} parameter names differ; missing={missing}, extra={extra}"
            )
    aggregated: dict[str, object] = {}
    for name in names:
        accumulator = None
        for update in updates:
            share = update.samples / total
            term = update.parameters[name] * share
            accumulator = term if accumulator is None else accumulator + term
        aggregated[name] = accumulator
    return aggregated


class FedAvg:
    """Sample-weighted parameter averaging with no extra state."""

    def initialize(
        self,
        parameters: Parameters,
        clients: Sequence[FederatedClient],
        config: Record,
    ) -> StrategyState:
        return {}

    def client_update(
        self,
        training: LocalTrainer,
        state: StrategyState,
        config: Record,
    ) -> ClientUpdate:
        result = training.train()
        return ClientUpdate(
            client=training.client.name,
            parameters=result.parameters,
            samples=result.samples,
            metrics=result.metrics,
            state={},
        )

    def aggregate(
        self,
        updates: Sequence[ClientUpdate],
        state: StrategyState,
        config: Record,
    ) -> AggregateResult:
        return AggregateResult(parameters=weighted_average(updates), state=state)

    def evaluate(
        self,
        parameters: Parameters,
        stage: str,
        evaluate: Callable[[Parameters], Record],
        config: Record,
    ) -> Record:
        return evaluate(parameters)

    def save_state(self, state: StrategyState) -> Record:
        return dict(state)

    def load_state(self, payload: Record) -> StrategyState:
        return dict(payload)

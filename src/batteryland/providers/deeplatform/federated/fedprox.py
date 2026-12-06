"""FedProx: FedAvg plus a per-step proximal term toward the global model."""

from __future__ import annotations

import math
from typing import Any

from batteryland.provider.federated import (
    ClientUpdate,
    LocalObjective,
    LocalTrainer,
    Parameters,
    Record,
    StrategyState,
)
from batteryland.providers.deeplatform.federated.fedavg import FedAvg


class FedProx(FedAvg):
    """FedAvg whose local objective includes ``mu / 2 * ||w - w_global||^2``."""

    def __init__(self, mu: float) -> None:
        if isinstance(mu, bool) or not isinstance(mu, (int, float)):
            raise ValueError("FedProx mu must be a number")
        value = float(mu)
        if not math.isfinite(value) or value < 0:
            raise ValueError("FedProx mu must be a finite non-negative number")
        self.mu = value

    def client_update(
        self,
        training: LocalTrainer,
        state: StrategyState,
        config: Record,
    ) -> ClientUpdate:
        result = training.train(self._objective())
        return ClientUpdate(
            client=training.client.name,
            parameters=result.parameters,
            samples=result.samples,
            metrics=result.metrics,
            state={},
        )

    def _objective(self) -> LocalObjective | None:
        if self.mu == 0.0:
            return None

        def proximal(
            parameters: Parameters,
            global_parameters: Parameters,
            loss: Any,
        ) -> Any:
            penalty: Any = None
            for name, value in parameters.items():
                difference = value - global_parameters[name]
                term = (difference * difference).sum()
                penalty = term if penalty is None else penalty + term
            if penalty is None:
                return loss
            return loss + 0.5 * self.mu * penalty

        return proximal

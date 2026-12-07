"""FedProx: FedAvg plus a per-step proximal term toward the global model."""

from __future__ import annotations

import math
from typing import Any

from batteryland_federated.contract import (
    LocalObjective,
    LocalSession,
    Parameters,
    Record,
    StrategyState,
)
from batteryland_federated.strategies.base import FedAvgClient, FedAvgServer, as_like


def _mu(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("FedProx 的 mu 必须是数字")
    result = float(value)
    if not math.isfinite(result) or result < 0:
        raise ValueError("FedProx 的 mu 必须是非负有限数字")
    return result


class FedProxServer(FedAvgServer):
    """FedAvg aggregation; the proximal term lives on the client."""

    def __init__(self, mu: float = 0.0) -> None:
        self.mu = _mu(mu)


class FedProxClient(FedAvgClient):
    """FedAvg whose local objective includes ``mu / 2 * ||w - w_global||^2``."""

    def __init__(self, mu: float = 0.0) -> None:
        self.mu = _mu(mu)

    def start(
        self,
        context: StrategyState,
        global_parameters: Parameters,
        config: Record,
    ) -> LocalSession:
        if self.mu == 0.0:
            return LocalSession()
        return LocalSession(objective=self._objective(global_parameters))

    def _objective(self, global_parameters: Parameters) -> LocalObjective:
        round_start = global_parameters

        def proximal(
            parameters: Parameters,
            global_parameters: Parameters,
            loss: Any,
        ) -> Any:
            penalty: Any = None
            for name, value in parameters.items():
                reference = round_start.get(name)
                if reference is None:
                    reference = global_parameters[name]
                difference = value - as_like(value, reference)
                term = (difference * difference).sum()
                penalty = term if penalty is None else penalty + term
            if penalty is None:
                return loss
            return loss + 0.5 * self.mu * penalty

        return proximal


def create(parameters: Record) -> tuple[FedProxServer, FedProxClient]:
    """Build both halves from one already-validated parameter mapping."""
    mu = parameters.get("mu", 0.0)
    return FedProxServer(mu=mu), FedProxClient(mu=mu)

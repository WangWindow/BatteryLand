"""Assemble the managed server's observation with the provider's strategies."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from batteryland.federated_server.manager import (
    FederatedServerProcess,
    RoomSnapshot,
    ServerState,
)
from batteryland.providers.federated import FederatedStrategySupport, FederatedSupport


@dataclass(frozen=True)
class FederatedServerView:
    """Everything the 联邦学习 → 服务端 page shows for one request."""

    state: ServerState
    url: str | None
    error: str | None
    rooms: tuple[RoomSnapshot, ...]
    strategies: tuple[FederatedStrategySupport, ...]


class FederatedServerService:
    """The process manager plus the strategies the selected provider declares."""

    def __init__(
        self,
        process: FederatedServerProcess,
        support: Callable[[], FederatedSupport | None],
    ) -> None:
        self.process = process
        self._support = support

    def status(self) -> FederatedServerView:
        snapshot = self.process.status()
        support = self._support()
        strategies = support.strategies if support is not None else ()
        return FederatedServerView(
            state=snapshot.state,
            url=snapshot.url,
            error=snapshot.error,
            rooms=snapshot.rooms,
            strategies=strategies,
        )

    def start(self) -> None:
        self.process.start()

    def stop(self) -> None:
        self.process.stop()

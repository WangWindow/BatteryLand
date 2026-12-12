"""Real localhost HTTP smoke test for the separate room operator contract."""

from __future__ import annotations

import asyncio
import importlib
import socket
import sys
import threading
import time
from pathlib import Path

import pytest
import uvicorn

from batteryland.providers.deeplatform.federated.room.operator import (
    OperatorClient,
    OperatorNotFoundError,
    RoomSpec,
    StrategySpec,
)
from tests.integration.test_federated_operator_contract import SERVER_SRC, _initial_model


def test_operator_room_over_localhost_ignores_environment_proxy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    sys.path.insert(0, str(SERVER_SRC))
    server_settings = importlib.import_module("batteryland_server.rooms.manager").ServerSettings
    create_app = importlib.import_module("batteryland_server.server.app").create_app

    with socket.socket() as bound:
        bound.bind(("127.0.0.1", 0))
        port = bound.getsockname()[1]
    app = create_app(
        server_settings(
            operator_token="localhost-operator-token", artifact_root=tmp_path / "server"
        )
    )
    server = uvicorn.Server(
        uvicorn.Config(app, host="127.0.0.1", port=port, access_log=False, log_level="warning")
    )
    thread = threading.Thread(target=server.run, daemon=True, name="room-operator-http-test")
    thread.start()
    try:
        deadline = time.monotonic() + 15
        while not server.started:
            assert thread.is_alive(), "room server exited during startup"
            assert time.monotonic() < deadline, "room server did not start"
            time.sleep(0.05)
        monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:1")
        monkeypatch.setenv("ALL_PROXY", "http://127.0.0.1:1")
        monkeypatch.setenv("NO_PROXY", "")

        async def scenario() -> None:
            async with OperatorClient(
                f"http://127.0.0.1:{port}", "localhost-operator-token", timeout=10
            ) as operator:
                room = await operator.create_room(
                    RoomSpec(
                        rounds=2,
                        local_epochs=1,
                        expected_clients=2,
                        min_updates=2,
                        max_concurrent=1,
                        join_timeout_seconds=30,
                        round_timeout_seconds=60,
                        strategy=StrategySpec(name="fedavg"),
                    ),
                    _initial_model(),
                )
                assert room.status == "waiting"
                assert len(await operator.list_rooms()) == 1
                assert (await operator.progress(room.room_id)).status == "waiting"
                assert await operator.last_weights(room.room_id)
                stopped = await operator.abort(room.room_id)
                assert stopped.failure is not None
                assert stopped.failure.reason == "aborted"
                assert (await operator.result(room.room_id)).status == "failed"
                assert (tmp_path / "server" / room.room_id / "result.json").is_file()

        asyncio.run(scenario())
    finally:
        server.should_exit = True
        thread.join(timeout=15)
        sys.path.remove(str(SERVER_SRC))
        assert not thread.is_alive(), "room server did not stop"


def test_server_restart_does_not_restore_a_waiting_room(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A real HTTP server restart loses a waiting room without creating another."""
    sys.path.insert(0, str(SERVER_SRC))
    server_settings = importlib.import_module("batteryland_server.rooms.manager").ServerSettings
    create_app = importlib.import_module("batteryland_server.server.app").create_app
    with socket.socket() as bound:
        bound.bind(("127.0.0.1", 0))
        port = bound.getsockname()[1]
    artifact_root = tmp_path / "server"
    servers: list[tuple[uvicorn.Server, threading.Thread]] = []

    def start_server() -> None:
        app = create_app(
            server_settings(operator_token="restart-operator-token", artifact_root=artifact_root)
        )
        server = uvicorn.Server(
            uvicorn.Config(app, host="127.0.0.1", port=port, access_log=False, log_level="warning")
        )
        thread = threading.Thread(target=server.run, daemon=True, name="room-restart-http-test")
        servers.append((server, thread))
        thread.start()
        deadline = time.monotonic() + 15
        while not server.started:
            assert thread.is_alive(), "room server exited during startup"
            assert time.monotonic() < deadline, "room server did not start"
            time.sleep(0.05)

    try:
        monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:1")
        monkeypatch.setenv("ALL_PROXY", "http://127.0.0.1:1")
        monkeypatch.setenv("NO_PROXY", "")
        start_server()

        async def create_room() -> str:
            async with OperatorClient(
                f"http://127.0.0.1:{port}", "restart-operator-token", timeout=10
            ) as operator:
                room = await operator.create_room(
                    RoomSpec(
                        rounds=2,
                        local_epochs=1,
                        expected_clients=2,
                        min_updates=2,
                        max_concurrent=1,
                        join_timeout_seconds=60,
                        round_timeout_seconds=60,
                        strategy=StrategySpec(name="fedavg"),
                    ),
                    _initial_model(),
                )
                assert room.status == "waiting"
                return room.room_id

        room_id = asyncio.run(create_room())
        first, thread = servers[-1]
        first.should_exit = True
        thread.join(timeout=15)
        assert not thread.is_alive(), "first room server did not stop"
        start_server()

        async def check_lost_room() -> None:
            async with OperatorClient(
                f"http://127.0.0.1:{port}", "restart-operator-token", timeout=10
            ) as operator:
                assert await operator.list_rooms() == []
                with pytest.raises(OperatorNotFoundError):
                    await operator.progress(room_id)
                with pytest.raises(OperatorNotFoundError):
                    await operator.result(room_id)

        asyncio.run(check_lost_room())
    finally:
        for server, thread in reversed(servers):
            server.should_exit = True
            if thread.is_alive():
                thread.join(timeout=15)
            assert not thread.is_alive(), "room server did not stop"
        sys.path.remove(str(SERVER_SRC))

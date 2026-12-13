"""The managed server process state machine, exercised without a real process."""

from __future__ import annotations

import signal
import subprocess
import sys
from pathlib import Path

import pytest

from batteryland.app.config import Settings
from batteryland.federated_server.manager import FederatedServerProcess, RoomSnapshot


class _Process:
    def __init__(self, returncode: int | None = None) -> None:
        self.pid = 4321
        self.returncode = returncode
        self.waits: list[float | None] = []
        self.fail_waits = 0

    def poll(self) -> int | None:
        return self.returncode

    def wait(self, timeout: float | None = None) -> int:
        self.waits.append(timeout)
        if self.fail_waits > 0:
            self.fail_waits -= 1
            raise subprocess.TimeoutExpired("federated-server", timeout or 0)
        if self.returncode is None:
            self.returncode = 0
        return self.returncode


class _Starter:
    def __init__(self, process: _Process) -> None:
        self.process = process
        self.calls: list[tuple[list[str], Path, dict[str, str]]] = []

    def __call__(self, command: list[str], cwd: Path, environment: dict[str, str]) -> _Process:
        self.calls.append((list(command), cwd, dict(environment)))
        return self.process


def _settings(tmp_path: Path, *, port: int = 8317) -> Settings:
    return Settings(data_dir=tmp_path / "state", federated_server_port=port)


def _rooms(url: str, token: str) -> list[RoomSnapshot]:
    assert url.startswith("http://")
    assert token
    return [
        RoomSnapshot(
            room_id="room-1",
            name="demo",
            status="waiting",
            round=0,
            rounds=2,
            expected_clients=2,
            joined=1,
            best_round=None,
            failure_reason=None,
            failure_detail=None,
        )
    ]


def _manager(
    tmp_path: Path,
    process: _Process,
    *,
    probe: bool = True,
    rooms=_rooms,
    room_result=None,
) -> tuple[FederatedServerProcess, _Starter, list[tuple[int, int]]]:
    starter = _Starter(process)
    signals: list[tuple[int, int]] = []
    manager = FederatedServerProcess(
        _settings(tmp_path),
        starter=starter,
        probe=lambda url, token: probe,
        list_rooms=rooms,
        room_result=room_result,
        clock=lambda: 0.0,
        sleep=lambda seconds: None,
        group_signal=lambda pid, signum: signals.append((pid, signum)),
        environment=lambda: {"PATH": "/bin"},
    )
    return manager, starter, signals


def test_start_runs_the_server_module_and_becomes_running(tmp_path: Path) -> None:
    process = _Process()
    manager, starter, _ = _manager(tmp_path, process)

    manager.start()

    [command, cwd, environment] = starter.calls[0]
    artifact_root = tmp_path / "state" / "federated-server"
    assert command == [
        sys.executable,
        "-m",
        "batteryland_federated.server",
        "--host",
        "127.0.0.1",
        "--port",
        "8317",
        "--artifact-root",
        str(artifact_root),
    ]
    assert cwd == tmp_path / "state"
    assert artifact_root.is_dir()
    assert environment["PATH"] == "/bin"
    assert environment["PYTHONUNBUFFERED"] == "1"
    assert environment["BATTERYLAND_SERVER_OPERATOR_TOKEN"]
    assert manager.connection() == (
        "http://127.0.0.1:8317",
        environment["BATTERYLAND_SERVER_OPERATOR_TOKEN"],
    )

    status = manager.status()
    assert status.state == "running"
    assert status.url == "http://127.0.0.1:8317"
    assert status.error is None
    assert [room.room_id for room in status.rooms] == ["room-1"]

    manager.start()
    assert len(starter.calls) == 1


def test_room_result_reads_one_room_with_the_operator_token(tmp_path: Path) -> None:
    calls: list[tuple[str, str, str]] = []
    result = {"room_id": "room-1", "status": "training", "round_results": []}

    def read(url: str, token: str, room_id: str) -> dict:
        calls.append((url, token, room_id))
        return result

    manager, starter, _ = _manager(tmp_path, _Process(), room_result=read)
    manager.start()
    token = starter.calls[0][2]["BATTERYLAND_SERVER_OPERATOR_TOKEN"]

    assert manager.room_result("room-1") == result
    assert calls == [("http://127.0.0.1:8317", token, "room-1")]

    manager.stop()
    assert manager.room_result("room-1") is None
    assert len(calls) == 1


def test_room_result_failure_degrades_to_none(tmp_path: Path) -> None:
    def read(url: str, token: str, room_id: str) -> dict:
        raise RuntimeError("server disappeared")

    manager, _, _ = _manager(tmp_path, _Process(), room_result=read)
    manager.start()

    assert manager.room_result("room-1") is None


def test_a_server_that_exits_during_start_fails_with_the_log_tail(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    settings.log_directory.mkdir(parents=True)
    (settings.log_directory / "federated-server.log").write_text(
        "uvicorn startup\n[Errno 98] Address already in use\n", encoding="utf-8"
    )
    manager, _, _ = _manager(tmp_path, _Process(returncode=2), probe=False)

    manager.start()

    status = manager.status()
    assert status.state == "failed"
    assert status.url == "http://127.0.0.1:8317"
    assert "退出码 2" in status.error
    assert "Address already in use" in status.error
    assert manager.connection() is None


def test_stop_signals_the_server_process_group(tmp_path: Path) -> None:
    process = _Process()
    manager, _, signals = _manager(tmp_path, process)
    manager.start()

    manager.stop()

    assert signals == [(4321, signal.SIGTERM)]
    assert process.waits == [10.0]
    status = manager.status()
    assert status.state == "stopped"
    assert status.url is None
    assert status.error is None
    assert status.rooms == ()
    assert manager.connection() is None


def test_stop_kills_a_process_that_ignores_the_termination_signal(tmp_path: Path) -> None:
    process = _Process()
    process.fail_waits = 1
    manager, _, signals = _manager(tmp_path, process)
    manager.start()

    manager.stop()

    assert signals == [(4321, signal.SIGTERM), (4321, signal.SIGKILL)]
    assert manager.status().state == "stopped"


def test_status_reports_a_process_that_died_after_starting(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    process = _Process()
    manager, _, _ = _manager(tmp_path, process)
    manager.start()

    process.returncode = 7
    settings.log_directory.mkdir(parents=True)
    (settings.log_directory / "federated-server.log").write_text(
        "started\nfatal: worker crashed\n", encoding="utf-8"
    )

    status = manager.status()

    assert status.state == "failed"
    assert "退出码 7" in status.error
    assert "fatal: worker crashed" in status.error
    assert manager.connection() is None
    assert manager.status().state == "failed"


def test_server_address_reads_environment(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("BATTERYLAND_FEDERATED_SERVER_HOST", "0.0.0.0")
    monkeypatch.setenv("BATTERYLAND_FEDERATED_SERVER_PORT", "9317")

    settings = Settings.from_env(tmp_path)

    assert settings.federated_server_host == "0.0.0.0"
    assert settings.federated_server_port == 9317
    assert settings.origins["federated_server_port"] == (
        "environment (BATTERYLAND_FEDERATED_SERVER_PORT)"
    )
    with pytest.raises(ValueError, match="federated_server_port"):
        Settings(federated_server_port=0, data_dir=tmp_path)

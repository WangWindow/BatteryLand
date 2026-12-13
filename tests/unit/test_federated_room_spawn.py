"""A federated run always starts the room controller with the managed server."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

import pytest

from batteryland.app.config import Settings
from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform.execution.coordinator import ExecutionCoordinator

COMMIT = "federated-test-commit"
RUNTIME = {"executable": "/python", "prefix": "/", "python_version": "3"}
SERVER_URL = "BATTERYLAND_FEDERATED_SERVER_URL"
OPERATOR_TOKEN = "BATTERYLAND_FEDERATED_OPERATOR_TOKEN"
JOIN_SECRET = "BATTERYLAND_FEDERATED_JOIN_SECRET"
MESSAGE = "联邦服务端未启动：请先到 联邦学习 → 服务端 启动服务端"


class _Worker:
    python = Path("/python")

    def identity(self) -> dict[str, str]:
        return dict(RUNTIME)

    def environment(self, overrides: dict[str, str]) -> dict[str, str]:
        # Match TrainingRuntime.environment: the child starts from the API's
        # own environment, so ambient secrets are present unless removed.
        return os.environ | overrides


class _Server:
    def __init__(self, connection: tuple[str, str] | None) -> None:
        self._connection = connection

    def connection(self) -> tuple[str, str] | None:
        return self._connection


@dataclass
class _Start:
    command: list[str]
    directory: Path
    experiment_id: str
    cwd: Path | None
    environment: dict[str, str]


class _Supervisor:
    def __init__(self) -> None:
        self.calls: list[_Start] = []

    def start(
        self,
        command: list[str],
        directory: Path,
        experiment_id: str,
        *,
        cwd: Path | None = None,
        environment: dict[str, str] | None = None,
    ) -> dict[str, object]:
        self.calls.append(
            _Start(
                command=list(command),
                directory=directory,
                experiment_id=experiment_id,
                cwd=cwd,
                environment=dict(environment or {}),
            )
        )
        return {"pid": 1000, "directory": str(directory)}


def _coordinator(
    tmp_path: Path, server: _Server | None
) -> tuple[ExecutionCoordinator, _Supervisor]:
    settings = Settings(
        data_dir=tmp_path / "state",
        provider_root=tmp_path / "provider",
    )
    supervisor = _Supervisor()
    coordinator = ExecutionCoordinator(
        settings,
        storage_root=tmp_path / "state",
        experiment_root=tmp_path / "state" / "experiments",
        runtime_root=tmp_path / "runtime",
        provider_commit=COMMIT,
        worker=_Worker(),
        supervisor=supervisor,
        control=lambda *args, **kwargs: None,
        identity=lambda: COMMIT,
        ensure_runtime=lambda: None,
        components=lambda: [],
        environment=lambda: {"PYTHONDONTWRITEBYTECODE": "1"},
        federated_server=lambda: server,
    )
    return coordinator, supervisor


def _prepared(tmp_path: Path, *, federated: bool = True) -> dict[str, object]:
    directory = tmp_path / "run"
    directory.mkdir(exist_ok=True)
    return {
        "experiment_id": "experiment-1",
        "intent_id": "intent-1",
        "input_manifest_sha256": "manifest",
        "provider_config_sha256": "config",
        "directory_ref": "experiments/experiment-1/runs/run",
        "requested_device": "cpu",
        "provider_commit": COMMIT,
        "runtime": dict(RUNTIME),
        "directory": str(directory),
        "federated": federated,
    }


def _controller_arguments(tmp_path: Path) -> list[str]:
    return [
        "/python",
        "-u",
        str(
            Path(__file__).resolve().parents[2]
            / "src/batteryland/providers/deeplatform/federated/room/room_controller.py"
        ),
        "--experiment-dir",
        str(tmp_path / "run"),
        "--provider-root",
        str((tmp_path / "provider").resolve()),
        "--runtime-root",
        str(tmp_path / "runtime"),
    ]


def test_federated_run_starts_the_controller_with_managed_credentials(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv(JOIN_SECRET, "ambient-join-secret")
    # Ambient values must never be the source of a room connection.
    monkeypatch.setenv(SERVER_URL, "http://ambient.invalid:1")
    monkeypatch.setenv(OPERATOR_TOKEN, "ambient-operator-token")
    server = _Server(("http://127.0.0.1:8317", "room-operator-token"))
    coordinator, supervisor = _coordinator(tmp_path, server)

    coordinator.spawn(_prepared(tmp_path))

    [start] = supervisor.calls
    assert start.command == _controller_arguments(tmp_path)
    assert all("room-operator-token" not in part for part in start.command)
    assert all("127.0.0.1:8317" not in part for part in start.command)
    assert start.environment[SERVER_URL] == "http://127.0.0.1:8317"
    assert start.environment[OPERATOR_TOKEN] == "room-operator-token"
    assert JOIN_SECRET not in start.environment


@pytest.mark.parametrize("server", [None, _Server(None)])
def test_federated_run_refuses_when_the_managed_server_is_stopped(
    tmp_path: Path, server: _Server | None
) -> None:
    coordinator, supervisor = _coordinator(tmp_path, server)

    with pytest.raises(DomainError) as error:
        coordinator.spawn(_prepared(tmp_path))

    assert error.value.symbol == "provider_unavailable"
    assert error.value.message == MESSAGE
    assert supervisor.calls == []


def test_an_ordinary_run_keeps_the_provider_command_without_credentials(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv(SERVER_URL, "http://127.0.0.1:8317")
    monkeypatch.setenv(OPERATOR_TOKEN, "ambient-token")
    monkeypatch.setenv(JOIN_SECRET, "ambient-join-secret")
    coordinator, supervisor = _coordinator(
        tmp_path, _Server(("http://127.0.0.1:8317", "managed-token"))
    )

    coordinator.spawn(_prepared(tmp_path, federated=False))

    [start] = supervisor.calls
    assert start.command == [
        "/python",
        "-u",
        str((tmp_path / "provider").resolve() / "main.py"),
        "--experiment-dir",
        str(tmp_path / "run"),
    ]
    assert SERVER_URL not in start.environment
    assert OPERATOR_TOKEN not in start.environment
    assert JOIN_SECRET not in start.environment


def test_the_controller_is_confined_to_the_scheduled_gpu(tmp_path: Path, monkeypatch) -> None:
    # The platform itself sees physical GPUs 2 and 3 as cuda:0 and cuda:1.
    monkeypatch.setenv("CUDA_VISIBLE_DEVICES", "2,3")
    coordinator, supervisor = _coordinator(tmp_path, _Server(("http://127.0.0.1:8317", "token")))
    prepared = _prepared(tmp_path) | {"requested_device": "cuda:1"}

    coordinator.spawn(prepared)

    [start] = supervisor.calls
    assert start.environment["CUDA_VISIBLE_DEVICES"] == "3"

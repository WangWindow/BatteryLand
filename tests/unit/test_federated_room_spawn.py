"""Federated execution enters room mode only through an explicit opt-in."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

import pytest

from batteryland.app.config import Settings
from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform.execution import coordinator
from batteryland.providers.deeplatform.execution.coordinator import ExecutionCoordinator

COMMIT = "federated-test-commit"
RUNTIME = {"executable": "/python", "prefix": "/", "python_version": "3"}
ROOM_MODE = "BATTERYLAND_FEDERATED_ROOM_MODE"
SERVER_URL = "BATTERYLAND_FEDERATED_SERVER_URL"
OPERATOR_TOKEN = "BATTERYLAND_FEDERATED_OPERATOR_TOKEN"
JOIN_SECRET = "BATTERYLAND_FEDERATED_JOIN_SECRET"


class _Worker:
    python = Path("/python")

    def identity(self) -> dict[str, str]:
        return dict(RUNTIME)

    def environment(self, overrides: dict[str, str]) -> dict[str, str]:
        # Match TrainingRuntime.environment: the child starts from the API's
        # own environment, so ambient secrets are present unless removed.
        return os.environ | overrides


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


def _coordinator(tmp_path: Path) -> tuple[ExecutionCoordinator, _Supervisor]:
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
        data_formats=object(),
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


def _entrypoint(name: str) -> str:
    return str(Path(coordinator.__file__).resolve().parents[1] / "federated" / name)


def _same_federated_arguments(tmp_path: Path, entrypoint: str) -> list[str]:
    return [
        "/python",
        "-u",
        _entrypoint(entrypoint),
        "--experiment-dir",
        str(tmp_path / "run"),
        "--provider-root",
        str((tmp_path / "provider").resolve()),
        "--runtime-root",
        str(tmp_path / "runtime"),
    ]


def test_default_federated_spawn_keeps_the_in_process_command_without_secrets(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv(SERVER_URL, "http://127.0.0.1:8317")
    monkeypatch.setenv(OPERATOR_TOKEN, "ambient-token")
    monkeypatch.setenv(JOIN_SECRET, "ambient-join-secret")
    coordinator, supervisor = _coordinator(tmp_path)

    coordinator.spawn(_prepared(tmp_path))

    [start] = supervisor.calls
    assert start.command == _same_federated_arguments(tmp_path, "runner.py")
    assert SERVER_URL not in start.environment
    assert OPERATOR_TOKEN not in start.environment
    assert JOIN_SECRET not in start.environment


@pytest.mark.parametrize("value", ["0", "true", "yes", ""])
def test_room_mode_values_other_than_one_keep_the_in_process_command(
    tmp_path: Path, monkeypatch, value: str
) -> None:
    # No credentials are configured: not opting in must still run in-process.
    monkeypatch.setenv(ROOM_MODE, value)
    coordinator, supervisor = _coordinator(tmp_path)

    coordinator.spawn(_prepared(tmp_path))

    [start] = supervisor.calls
    assert start.command == _same_federated_arguments(tmp_path, "runner.py")


def test_room_mode_controller_receives_the_url_and_token_only_via_environment(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv(ROOM_MODE, "1")
    monkeypatch.setenv(SERVER_URL, "  http://127.0.0.1:8317  ")
    monkeypatch.setenv(OPERATOR_TOKEN, "  room-operator-token  ")
    monkeypatch.setenv(JOIN_SECRET, "ambient-join-secret")
    coordinator, supervisor = _coordinator(tmp_path)

    coordinator.spawn(_prepared(tmp_path))

    [start] = supervisor.calls
    assert start.command == _same_federated_arguments(tmp_path, "room/room_controller.py")
    assert all("room-operator-token" not in part for part in start.command)
    assert all("127.0.0.1:8317" not in part for part in start.command)
    assert start.environment[SERVER_URL] == "http://127.0.0.1:8317"
    assert start.environment[OPERATOR_TOKEN] == "room-operator-token"
    assert JOIN_SECRET not in start.environment


@pytest.mark.parametrize(
    ("url", "token", "missing"),
    [
        (None, "operator-token", [SERVER_URL]),
        ("   ", "operator-token", [SERVER_URL]),
        ("http://127.0.0.1:8317", None, [OPERATOR_TOKEN]),
        ("http://127.0.0.1:8317", "   ", [OPERATOR_TOKEN]),
        (None, None, [SERVER_URL, OPERATOR_TOKEN]),
    ],
)
def test_room_mode_refuses_missing_or_blank_credentials(
    tmp_path: Path,
    monkeypatch,
    url: str | None,
    token: str | None,
    missing: list[str],
) -> None:
    monkeypatch.setenv(ROOM_MODE, "1")
    if url is not None:
        monkeypatch.setenv(SERVER_URL, url)
    if token is not None:
        monkeypatch.setenv(OPERATOR_TOKEN, token)
    coordinator, supervisor = _coordinator(tmp_path)

    with pytest.raises(DomainError) as error:
        coordinator.spawn(_prepared(tmp_path))

    assert error.value.symbol == "provider_unavailable"
    for name in missing:
        assert name in error.value.message
    assert supervisor.calls == []


def test_room_mode_does_not_change_a_non_federated_command(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv(ROOM_MODE, "1")
    coordinator, supervisor = _coordinator(tmp_path)

    coordinator.spawn(_prepared(tmp_path, federated=False))

    [start] = supervisor.calls
    assert start.command == [
        "/python",
        "-u",
        str((tmp_path / "provider").resolve() / "main.py"),
        "--experiment-dir",
        str(tmp_path / "run"),
    ]

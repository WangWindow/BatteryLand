"""ProcessSupervisor must not leak federated credentials from the API process."""

from __future__ import annotations

import os
from pathlib import Path

from batteryland.common import processes
from batteryland.common.processes import ProcessSupervisor

TOKEN = "BATTERYLAND_FEDERATED_OPERATOR_TOKEN"
JOIN_SECRET = "BATTERYLAND_FEDERATED_JOIN_SECRET"


def _capture_start(
    monkeypatch, tmp_path: Path, *, environment: dict[str, str] | None = None
) -> tuple[dict[str, str], object]:
    captured: dict[str, object] = {}

    class _Popen:
        def __init__(self, command: list[str], **options: object) -> None:
            self.pid = 4242
            captured["command"] = command
            captured["options"] = options

    monkeypatch.setattr(processes.subprocess, "Popen", _Popen)
    monkeypatch.setattr(
        processes,
        "process_identity",
        lambda pid: {
            "pid": pid,
            "pgid": 4242,
            "start_ticks": 7,
            "state": "S",
            "uid": os.getuid(),
        },
    )
    ProcessSupervisor().start(
        ["python", "-c", "pass"],
        tmp_path,
        "experiment-1",
        environment=environment,
    )
    options = captured["options"]
    assert isinstance(options, dict)
    env = options["env"]
    assert isinstance(env, dict)
    return env, options


def test_start_strips_federated_secrets_from_the_inherited_environment(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv(TOKEN, "ambient-token")
    monkeypatch.setenv(JOIN_SECRET, "ambient-join-secret")
    monkeypatch.setenv("BATTERYLAND_UNRELATED_SETTING", "kept")

    env, options = _capture_start(monkeypatch, tmp_path)

    assert TOKEN not in env
    assert JOIN_SECRET not in env
    assert env["BATTERYLAND_UNRELATED_SETTING"] == "kept"
    assert env["BATTERYLAND_EXECUTION_ID"] == "experiment-1"
    assert options["start_new_session"] is True


def test_explicit_environment_can_pass_only_the_controller_token(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv(TOKEN, "ambient-token")
    monkeypatch.setenv(JOIN_SECRET, "ambient-join-secret")

    env, _ = _capture_start(
        monkeypatch,
        tmp_path,
        environment={TOKEN: "controller-token"},
    )

    assert env[TOKEN] == "controller-token"
    assert JOIN_SECRET not in env

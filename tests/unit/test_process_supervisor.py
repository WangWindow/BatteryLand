"""Process supervision must recognise receipts written before an API restart."""

import os
from pathlib import Path

from batteryland.common import processes
from batteryland.common.processes import ProcessSupervisor


def receipt_for(boot_id: str, directory: Path) -> dict:
    return {
        "experiment_id": "experiment-1",
        "pid": os.getpid(),
        "pgid": os.getpgrp(),
        "uid": os.getuid(),
        "start_ticks": 5,
        "boot_id": boot_id,
        "directory": str(directory),
    }


def test_fresh_supervisor_recognises_a_receipt_from_this_boot(tmp_path, monkeypatch) -> None:
    supervisor = ProcessSupervisor()
    assert supervisor.boot_id is None, "/proc is read lazily so data-only hosts can start"
    boot_id = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    receipt = receipt_for(boot_id, tmp_path)
    monkeypatch.setattr(
        processes,
        "process_identity",
        lambda pid: {"start_ticks": 5, "pgid": receipt["pgid"], "uid": os.getuid()},
    )
    monkeypatch.setattr(supervisor, "_members", lambda pgid: [])

    observed = supervisor.observe(receipt)

    assert observed["identity_matches"] is True
    assert observed["alive"] is False, "not a child of this supervisor and no group members"


def test_receipt_from_another_boot_is_not_trusted(tmp_path, monkeypatch) -> None:
    supervisor = ProcessSupervisor()
    receipt = receipt_for("00000000-0000-0000-0000-000000000000", tmp_path)
    monkeypatch.setattr(supervisor, "_members", lambda pgid: [])

    observed = supervisor.observe(receipt)

    assert observed["identity_matches"] is False
    assert observed["alive"] is False


FEDERATED_SENTINELS = {
    "BATTERYLAND_FEDERATED_SERVER_URL": "ambient-server",
    "BATTERYLAND_FEDERATED_OPERATOR_TOKEN": "ambient-token",
    "BATTERYLAND_FEDERATED_JOIN_SECRET": "ambient-join",
}


class _FakeProcess:
    pid = 4242


def captured_start_environment(monkeypatch, tmp_path, environment):
    captured: list[dict[str, str]] = []

    def fake_popen(command, **arguments):
        captured.append(arguments["env"])
        return _FakeProcess()

    monkeypatch.setattr(processes, "require_process_groups", lambda: None)
    monkeypatch.setattr(processes.subprocess, "Popen", fake_popen)
    monkeypatch.setattr(
        processes,
        "process_identity",
        lambda pid: {
            "pid": pid,
            "pgid": pid,
            "start_ticks": 1,
            "state": "S",
            "uid": os.getuid(),
        },
    )
    supervisor = ProcessSupervisor()
    monkeypatch.setattr(supervisor, "_ensure_boot_id", lambda: "boot")
    supervisor.start(["python", "-c", "pass"], tmp_path, "experiment-1", environment=environment)
    return captured[0]


def test_start_scrubs_ambient_credentials_but_keeps_explicit_room_values(
    tmp_path, monkeypatch
) -> None:
    for name, value in FEDERATED_SENTINELS.items():
        monkeypatch.setenv(name, value)
    monkeypatch.setenv("PYTHONHOME", "/ambient-python-home")

    child = captured_start_environment(
        monkeypatch,
        tmp_path,
        {
            "BATTERYLAND_FEDERATED_SERVER_URL": "room-server",
            "BATTERYLAND_FEDERATED_OPERATOR_TOKEN": "room-token",
        },
    )

    assert child["BATTERYLAND_FEDERATED_SERVER_URL"] == "room-server"
    assert child["BATTERYLAND_FEDERATED_OPERATOR_TOKEN"] == "room-token"
    assert "BATTERYLAND_FEDERATED_JOIN_SECRET" not in child
    assert "ambient-token" not in child.values()
    assert "ambient-join" not in child.values()
    assert "PYTHONHOME" not in child
    assert child["BATTERYLAND_EXECUTION_ID"] == "experiment-1"


def test_start_does_not_inherit_ambient_token_or_join(tmp_path, monkeypatch) -> None:
    for name, value in FEDERATED_SENTINELS.items():
        monkeypatch.setenv(name, value)

    child = captured_start_environment(
        monkeypatch, tmp_path, {"BATTERYLAND_FEDERATED_SERVER_URL": "room-server"}
    )

    assert child["BATTERYLAND_FEDERATED_SERVER_URL"] == "room-server"
    assert "BATTERYLAND_FEDERATED_OPERATOR_TOKEN" not in child
    assert "BATTERYLAND_FEDERATED_JOIN_SECRET" not in child


def test_start_keeps_an_explicit_pythonhome_override(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("PYTHONHOME", "/ambient-python-home")

    child = captured_start_environment(
        monkeypatch, tmp_path, {"PYTHONHOME": "/explicit-python-home"}
    )

    assert child["PYTHONHOME"] == "/explicit-python-home"

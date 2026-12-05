"""Process supervision must recognise receipts written before an API restart."""

import os
from pathlib import Path

from batteryland.experiments.scheduler import processes
from batteryland.experiments.scheduler.processes import ProcessSupervisor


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

"""Children that run project code never inherit federated credentials."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from typing import Any

import pytest

from batteryland.app import doctor
from batteryland.app.config import Settings
from batteryland.common.environment import FEDERATED_CREDENTIAL_VARIABLES
from batteryland.datasets.batteries.pipeline import worker_runner
from batteryland.datasets.batteries.pipeline.worker_runner import WorkerRunner

AMBIENT = {
    "BATTERYLAND_FEDERATED_SERVER_URL": "http://127.0.0.1:1",
    "BATTERYLAND_FEDERATED_OPERATOR_TOKEN": "ambient-token",
    "BATTERYLAND_FEDERATED_JOIN_SECRET": "ambient-join",
    "PYTHONHOME": "/ambient/pythonhome",
}


def _assert_scrubbed(environment: dict[str, str] | None) -> None:
    assert environment is not None
    assert set(FEDERATED_CREDENTIAL_VARIABLES).isdisjoint(environment)
    assert "PYTHONHOME" not in environment
    assert "ambient-token" not in environment.values()
    assert environment["PATH"] == os.environ["PATH"]


def test_analysis_worker_does_not_inherit_ambient_credentials(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in AMBIENT.items():
        monkeypatch.setenv(name, value)
    captured: dict[str, dict[str, str] | None] = {}

    def popen(command: list[str], **kwargs: Any) -> None:
        captured["env"] = kwargs.get("env")
        raise OSError("capture only")

    monkeypatch.setattr(worker_runner.subprocess, "Popen", popen)
    runner = WorkerRunner(tmp_path, timeout_seconds=5.0, memory_limit_bytes=1024**3)

    with pytest.raises(OSError):
        runner.run({"kind": "probe"})

    _assert_scrubbed(captured["env"])


def test_doctor_training_probe_does_not_inherit_ambient_credentials(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in AMBIENT.items():
        monkeypatch.setenv(name, value)
    python = tmp_path / "python"
    python.write_text("#!/bin/sh\n", encoding="utf-8")
    python.chmod(0o755)
    settings = Settings(data_dir=tmp_path / "var", source_roots={}, training_python=python)
    captured: dict[str, dict[str, str] | None] = {}

    def run(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        captured["env"] = kwargs.get("env")
        return subprocess.CompletedProcess(
            command,
            0,
            stdout=json.dumps({"torch": True, "version": "0.0", "cuda": False}),
            stderr="",
        )

    monkeypatch.setattr(doctor.subprocess, "run", run)

    doctor._training_check(settings)

    _assert_scrubbed(captured["env"])
    environment = captured["env"]
    assert environment is not None
    assert environment["PYTHONDONTWRITEBYTECODE"] == "1"


def test_bridge_writer_without_explicit_environment_scrubs_ambient_credentials(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from batteryland.providers.deeplatform.federated.room import room_controller
    from batteryland.providers.deeplatform.federated.room.room_controller import (
        BridgeModelWriter,
        RoomPreparationError,
    )

    for name, value in AMBIENT.items():
        monkeypatch.setenv(name, value)
    captured: dict[str, dict[str, str] | None] = {}

    def run(command: list[str], **kwargs: Any) -> None:
        captured["env"] = kwargs.get("env")
        raise OSError("capture only")

    monkeypatch.setattr(room_controller.subprocess, "run", run)
    writer = BridgeModelWriter(provider_root=tmp_path, runtime_root=tmp_path)

    with pytest.raises(RoomPreparationError):
        writer(
            config={"mate": {"device": "auto"}},
            target=tmp_path / "initial.safetensors",
            source=None,
        )

    _assert_scrubbed(captured["env"])

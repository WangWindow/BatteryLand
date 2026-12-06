"""Persistent validation worker policies against a small stub bridge."""

from __future__ import annotations

import os
import sys
import time
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform.validation_worker import ValidationWorker
from tests.waits import LIVENESS_TIMEOUT

STUB = """\
import json
import os
import sys
import time


def identity():
    return {
        "executable": sys.executable,
        "prefix": sys.prefix,
        "python_version": sys.version.split()[0],
    }


init = json.loads(sys.stdin.readline())
mode = os.environ.get("STUB_MODE", "ok")
log = os.environ.get("STUB_PID_LOG")
started = 0
if log:
    with open(log, "a", encoding="utf-8") as stream:
        stream.write(f"{os.getpid()}\\n")
    with open(log, encoding="utf-8") as stream:
        started = len([line for line in stream if line.strip()])
runtime = identity()
if mode == "bad_runtime":
    runtime["prefix"] = "/unexpected-environment"
commit = "0" * 40 if mode == "bad_commit" else init["provider_commit"]
print(json.dumps({"event": "ready", "ok": True, "provider_commit": commit,
                  "runtime": runtime}), flush=True)
count = 0
for line in sys.stdin:
    if not line.strip():
        continue
    count += 1
    if ((mode == "crash_once" and started == 1) or mode == "crash_always") and count == 1:
        sys.exit(3)
    if mode == "hang_once" and started == 1 and count == 1:
        time.sleep(30)
    print(json.dumps({"ok": True, "data": {"pid": os.getpid(), "count": count},
                      "runtime": runtime}), flush=True)
"""


def expected_runtime() -> dict[str, str]:
    return {
        "executable": sys.executable,
        "prefix": sys.prefix,
        "python_version": sys.version.split()[0],
    }


@pytest.fixture
def factory(tmp_path: Path) -> Iterator[Callable[..., tuple[ValidationWorker, Path]]]:
    workers: list[ValidationWorker] = []
    script = tmp_path / "stub_bridge.py"
    script.write_text(STUB, encoding="utf-8")
    log = tmp_path / "pids.log"

    def create(mode: str = "ok", **overrides) -> tuple[ValidationWorker, Path]:
        environment = os.environ | {"STUB_MODE": mode, "STUB_PID_LOG": str(log)}
        options = {
            "cold_timeout": 10,
            "request_timeout": 2,
            "idle_timeout": 600,
            "idle_poll": 0.05,
        } | overrides
        worker = ValidationWorker(
            Path(sys.executable),
            script,
            provider_root=tmp_path,
            runtime_root=tmp_path / "runtime",
            provider_commit="a" * 40,
            environment=lambda: environment,
            expected_runtime=expected_runtime,
            **options,
        )
        workers.append(worker)
        return worker, log

    yield create
    for worker in workers:
        worker.stop()


def pids(log: Path) -> list[int]:
    return [int(line) for line in log.read_text().splitlines() if line]


def test_sequential_requests_reuse_one_process(factory):
    worker, log = factory()
    first = worker.request({"operation": "validate"})
    second = worker.request({"operation": "validate"})
    assert first["data"]["pid"] == second["data"]["pid"]
    assert [first["data"]["count"], second["data"]["count"]] == [1, 2]
    assert worker.is_ready
    assert len(pids(log)) == 1


def test_handshake_rejects_wrong_provider_commit(factory):
    worker, _ = factory("bad_commit")
    with pytest.raises(DomainError) as error:
        worker.request({"operation": "validate"})
    assert error.value.symbol == "provider_unavailable"
    assert not worker.is_ready


def test_handshake_rejects_wrong_runtime_identity(factory):
    worker, _ = factory("bad_runtime")
    with pytest.raises(DomainError) as error:
        worker.request({"operation": "validate"})
    assert error.value.symbol == "provider_unavailable"
    assert "environment" in error.value.message
    assert not worker.is_ready


def test_crash_is_retried_by_a_fresh_process(factory):
    worker, log = factory("crash_once")
    with pytest.raises(DomainError) as error:
        worker.request({"operation": "validate"})
    assert error.value.symbol == "provider_unavailable"
    assert worker.pid is None
    assert worker.request({"operation": "validate"})["data"]["pid"] == pids(log)[1]
    assert len(set(pids(log))) == 2


def test_timeout_kills_and_restarts_the_process(factory):
    worker, log = factory("hang_once", request_timeout=0.4)
    started = time.monotonic()
    with pytest.raises(DomainError) as error:
        worker.request({"operation": "validate"})
    assert "timed out" in error.value.message
    assert time.monotonic() - started < 5
    assert worker.pid is None

    response = worker.request({"operation": "validate"})
    assert response["data"]["pid"] == pids(log)[1]
    assert len(set(pids(log))) == 2


def test_idle_shutdown_and_lazy_restart(factory):
    worker, log = factory(idle_timeout=0.3, idle_poll=0.05)
    first = worker.request({"operation": "validate"})
    deadline = time.monotonic() + LIVENESS_TIMEOUT
    while worker.is_ready and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not worker.is_ready
    assert worker.pid is None

    second = worker.request({"operation": "validate"})
    assert second["data"]["count"] == 1
    assert first["data"]["pid"] in pids(log)
    assert len(set(pids(log))) == 2


def test_stop_terminates_the_process(factory):
    worker, _ = factory()
    worker.request({"operation": "validate"})
    assert worker.is_ready
    worker.stop()
    deadline = time.monotonic() + LIVENESS_TIMEOUT
    while worker.pid is not None and time.monotonic() < deadline:
        time.sleep(0.05)
    assert worker.pid is None

"""Concurrency, priority and process-safety tests for the analysis queue."""

import subprocess
import threading
import time
from pathlib import Path
from typing import Any, cast

from batteryland.config import Settings, clamp_analysis_workers
from batteryland.datasets.analysis import service as service_module
from batteryland.datasets.analysis.service import (
    BULK,
    ON_DEMAND,
    AnalysisService,
    WorkerRunner,
)


class NoopAnalysis:
    def counts(self) -> dict[str, int]:
        return {"total": 0, "analyzed": 0, "failed": 0}

    def save_cycle_cache(self, *args: Any, **kwargs: Any) -> None:
        pass


class NoopUnit:
    def __init__(self) -> None:
        self.analysis = NoopAnalysis()


class NoopUnits:
    def __call__(self) -> NoopUnits:
        return self

    def __enter__(self) -> NoopUnit:
        return NoopUnit()

    def __exit__(self, *exc_info: Any) -> bool:
        return False


def make_service(tmp_path: Path, runner: Any, workers: int) -> AnalysisService:
    return AnalysisService(
        NoopUnits(),
        cast(Any, None),
        source_roots={},
        provider_root=tmp_path / "provider",
        data_dir=tmp_path / "data",
        runner=runner,
        workers=workers,
        wait_seconds=1.0,
    )


def enqueue(service: AnalysisService, key: str, *, priority: int = BULK) -> None:
    digest = f"{abs(hash(key)):064d}"
    service._enqueue(
        ("samples", digest, "params", 0),
        {"action": "samples", "file_name": key, "key": key, "sha": digest},
        priority=priority,
        battery_id=None,
    )


def wait_until(predicate, timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("Condition was not reached before the timeout")


class BarrierRunner:
    def __init__(self, workers: int) -> None:
        self.barrier = threading.Barrier(workers)
        self.release = threading.Event()
        self.lock = threading.Lock()
        self.started: list[str] = []
        self.active = 0
        self.max_active = 0
        self.stopped = 0

    def run(self, request: dict) -> dict:
        with self.lock:
            self.started.append(request["key"])
            self.active += 1
            self.max_active = max(self.max_active, self.active)
        self.barrier.wait(timeout=10)
        self.release.wait(timeout=10)
        with self.lock:
            self.active -= 1
        return {"content_sha256": request["sha"]}

    def stop(self) -> None:
        self.stopped += 1
        self.release.set()


def test_parallel_workers_run_tasks_concurrently_within_the_limit(tmp_path: Path) -> None:
    runner = BarrierRunner(3)
    service = make_service(tmp_path, runner, 3)
    service.start()
    try:
        for index in range(3):
            enqueue(service, f"cell-{index}.pkl")
        wait_until(lambda: service.index_status()["active"] == 3)
        wait_until(lambda: len(runner.started) == 3)
        status = service.index_status()
        assert status["workers"] == 3
        assert status["active"] == 3
        assert status["queued"] == 0
        assert status["state"] == "running"
        assert sorted(status["active_files"]) == [f"cell-{index}.pkl" for index in range(3)]
        assert status["current"]["file_name"] in status["active_files"]
        assert runner.max_active == 3
        runner.release.set()
        wait_until(
            lambda: service.index_status()["active"] == 0 and service.index_status()["queued"] == 0
        )
    finally:
        service.close()
    assert runner.stopped == 1


class KeyedRunner:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.events: dict[str, threading.Event] = {}
        self.started: list[str] = []

    def run(self, request: dict) -> dict:
        event = threading.Event()
        with self.lock:
            self.events[request["key"]] = event
            self.started.append(request["key"])
        event.wait(timeout=10)
        return {"content_sha256": request["sha"]}

    def release(self, key: str) -> None:
        deadline = time.monotonic() + 5
        while True:
            with self.lock:
                event = self.events.get(key)
            if event is not None:
                event.set()
                return
            if time.monotonic() > deadline:
                raise AssertionError(f"Task never started: {key}")
            time.sleep(0.01)

    def stop(self) -> None:
        with self.lock:
            events = list(self.events.values())
        for event in events:
            event.set()


def test_on_demand_tasks_run_before_queued_bulk_tasks(tmp_path: Path) -> None:
    runner = KeyedRunner()
    service = make_service(tmp_path, runner, 2)
    service.start()
    try:
        enqueue(service, "bulk-1.pkl")
        enqueue(service, "bulk-2.pkl")
        wait_until(lambda: len(runner.started) == 2)
        enqueue(service, "bulk-3.pkl", priority=BULK)
        enqueue(service, "on-demand.pkl", priority=ON_DEMAND)

        runner.release("bulk-1.pkl")
        wait_until(lambda: "on-demand.pkl" in runner.started)
        for key in ("bulk-2.pkl", "bulk-3.pkl", "on-demand.pkl"):
            runner.release(key)
        wait_until(
            lambda: service.index_status()["active"] == 0 and service.index_status()["queued"] == 0
        )
        assert runner.started.index("on-demand.pkl") < runner.started.index("bulk-3.pkl")
    finally:
        service.close()


def test_runner_stop_kills_every_running_process(tmp_path: Path, monkeypatch) -> None:
    runner = WorkerRunner(tmp_path / "tasks", timeout_seconds=30.0, memory_limit_bytes=1024**3)
    instances: list[Any] = []
    killed: list[int] = []

    class FakeProcess:
        def __init__(self, command, **kwargs) -> None:
            self.pid = 1000 + len(instances)
            self.returncode = None
            self.release = threading.Event()
            instances.append(self)

        def wait(self, timeout: float | None = None) -> int:
            self.release.wait(timeout)
            if not self.release.is_set():
                raise subprocess.TimeoutExpired(self.pid, timeout)
            self.returncode = -9
            return -9

    def killpg(pgid: int, sig: int) -> None:
        killed.append(pgid)
        for process in instances:
            if process.pid == pgid:
                process.release.set()

    monkeypatch.setattr(service_module.subprocess, "Popen", FakeProcess)
    monkeypatch.setattr(service_module.os, "getpgid", lambda pid: pid)
    monkeypatch.setattr(service_module.os, "killpg", killpg)

    failures: list[BaseException] = []

    def run() -> None:
        try:
            runner.run({"action": "samples"})
        except BaseException as exc:
            failures.append(exc)

    threads = [threading.Thread(target=run) for _ in range(2)]
    for thread in threads:
        thread.start()
    wait_until(lambda: len(instances) == 2)
    runner.stop()
    for thread in threads:
        thread.join(timeout=5)
    assert sorted(killed) == sorted(process.pid for process in instances)
    assert len(failures) == 2


def test_analysis_worker_setting_is_clamped(tmp_path: Path, monkeypatch) -> None:
    assert clamp_analysis_workers(-5) == 1
    assert clamp_analysis_workers(0) == 1
    assert clamp_analysis_workers(4) == 4
    assert clamp_analysis_workers(99) == 16
    assert Settings(data_dir=tmp_path, analysis_workers=0).analysis_workers == 1
    assert Settings(data_dir=tmp_path, analysis_workers=99).analysis_workers == 16

    monkeypatch.setenv("BATTERYLAND_ANALYSIS_WORKERS", "0")
    assert Settings.from_env(tmp_path).analysis_workers == 1
    monkeypatch.setenv("BATTERYLAND_ANALYSIS_WORKERS", "8")
    assert Settings.from_env(tmp_path).analysis_workers == 8
    monkeypatch.setenv("BATTERYLAND_ANALYSIS_WORKERS", "99")
    assert Settings.from_env(tmp_path).analysis_workers == 16
    monkeypatch.setenv("BATTERYLAND_ANALYSIS_WORKERS", "not-a-number")
    assert Settings.from_env(tmp_path).analysis_workers == 4

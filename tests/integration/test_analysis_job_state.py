"""Analysis index membership lives in storage and survives a service restart."""

import hashlib
import threading
import time
from pathlib import Path
from typing import Any

import pytest

from batteryland.datasets.batteries import contract
from batteryland.datasets.batteries.service import AnalysisService
from batteryland.db.database import Database
from batteryland.providers.deeplatform.data_formats import DeeplatformDataFormats
from tests.app_support import open_database
from tests.support import example_cycle, write_battery_cell
from tests.waits import LIVENESS_TIMEOUT


def _result(request: dict[str, Any]) -> dict[str, Any]:
    path = Path(request["path"])
    return {
        "content_sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        "schema_version": contract.SCHEMA_VERSION,
        "cycles": {"number": []},
        "metadata": {},
        "trajectory": {},
        "cycle_count": 0,
    }


class ImmediateRunner:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.started: list[str] = []
        self.stopped = False

    def run(self, request: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            self.started.append(request["file_name"])
        return _result(request)

    def stop(self) -> None:
        self.stopped = True


class GateRunner:
    """Block every analyze task until the test releases that file."""

    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.events: dict[str, threading.Event] = {}
        self.started: list[str] = []

    def run(self, request: dict[str, Any]) -> dict[str, Any]:
        event = threading.Event()
        with self.lock:
            self.events[request["file_name"]] = event
            self.started.append(request["file_name"])
        event.wait(timeout=30)
        return _result(request)

    def release(self, name: str) -> None:
        deadline = time.monotonic() + LIVENESS_TIMEOUT
        while True:
            with self.lock:
                event = self.events.get(name)
            if event is not None:
                event.set()
                return
            if time.monotonic() > deadline:
                raise AssertionError(f"Task never started: {name}")
            time.sleep(0.01)

    def release_all(self) -> None:
        with self.lock:
            events = list(self.events.values())
        for event in events:
            event.set()

    def stop(self) -> None:
        self.release_all()


@pytest.fixture
def database(tmp_path: Path) -> Database:
    database = open_database(tmp_path / "platform.sqlite")
    return database


def register(database: Database, root: Path, names: list[str]) -> dict[str, str]:
    identities: dict[str, str] = {}
    with database.unit_of_work() as unit:
        source = unit.resources.add_source("demo", "demo", "available")
        for index, name in enumerate(names):
            relative_key = f"MICH/{name}"
            write_battery_cell(root / relative_key, cycles=[example_cycle(index + 1)])
            battery = unit.resources.add_battery(
                {
                    "source_id": source["id"],
                    "file_name": name,
                    "relative_key": relative_key,
                    "availability": "available",
                    "metadata": {},
                }
            )
            identities[name] = battery["id"]
    return identities


def make_service(database: Database, root: Path, runner: Any) -> AnalysisService:
    return AnalysisService(
        database.unit_of_work,
        None,  # type: ignore[arg-type]
        source_roots={"demo": root},
        formats=DeeplatformDataFormats(root / "provider"),
        data_dir=root / "data",
        runner=runner,
        workers=2,
        wait_seconds=1.0,
    )


def wait_for(predicate, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.02)
    raise AssertionError("Condition was not reached before the timeout")


def membership(database: Database, job_id: str) -> dict[str, str]:
    with database.engine.connect() as connection:
        return {
            str(row[0]): str(row[1])
            for row in connection.exec_driver_sql(
                "SELECT battery_id, job_outcome FROM battery_analysis_status "
                "WHERE job_id = ? ORDER BY battery_id",
                (job_id,),
            )
        }


def test_job_numbers_survive_a_mid_run_restart_and_resume_only_pending(
    database: Database, tmp_path: Path
) -> None:
    root = tmp_path / "source"
    names = [f"cell-{index}.pkl" for index in range(8)]
    register(database, root, names)
    gate = GateRunner()
    first = make_service(database, root, gate)
    first.start()
    try:
        enqueued = first.enqueue_index(job_id="job-restart")
        assert enqueued["job"] == {"total": 8, "done": 0, "up_to_date": 0}
        wait_for(lambda: first.index_status()["active"] == 2)
        for name in names[:3]:
            gate.release(name)
        wait_for(lambda: first.index_status()["job"] == {"total": 8, "done": 3, "up_to_date": 0})
        # Pause so no new task starts, let the in-flight ones land, then capture
        # the exact counters the process reports before it stops.
        first.pause()
        gate.release_all()
        wait_for(lambda: first.index_status()["active"] == 0)
        before = first.index_status()["job"]
    finally:
        first.close()
    assert before["total"] == 8
    assert 0 < before["done"] < 8

    # A brand-new service over the same database, without a resume, reports the
    # identical stored numbers.
    second_runner = ImmediateRunner()
    second = make_service(database, root, second_runner)
    second.start()
    try:
        recovered = second.index_status()
        assert recovered["job"] == before
        # The queue length also comes from storage, so it matches the paused
        # job's remaining members without any live task in memory.
        assert recovered["queued"] == before["total"] - before["done"]
        # A resume enqueues only the members that are still pending.
        resumed = second.enqueue_index(job_id="job-restart")
        assert resumed["job"] == before
        wait_for(lambda: second.index_status()["job"]["done"] == 8)
        assert len(second_runner.started) == 8 - before["done"]
        complete = second.index_status()
        assert complete["job"] == {"total": 8, "done": 8, "up_to_date": 0}
        assert complete["queued"] == 0
    finally:
        second.close()


def test_pause_keeps_membership_and_cancel_clears_it(database: Database, tmp_path: Path) -> None:
    root = tmp_path / "source"
    names = ["a.pkl", "b.pkl", "c.pkl"]
    register(database, root, names)
    gate = GateRunner()
    service = make_service(database, root, gate)
    service.start()
    try:
        service.enqueue_index(job_id="job-pause")
        wait_for(lambda: service.index_status()["active"] == 2)
        assert service.pause()["job"] == {"total": 3, "done": 0, "up_to_date": 0}
        # Pausing keeps the membership and its real numbers.
        assert set(membership(database, "job-pause").values()) == {"pending"}
        assert service.cancel_index()["job"] is None
        assert membership(database, "job-pause") == {}
        with database.unit_of_work() as unit:
            assert unit.analysis.current_job_id() is None
    finally:
        gate.stop()
        service.close()


def test_forced_rebuild_replaces_membership_and_normal_recheck_is_up_to_date(
    database: Database, tmp_path: Path
) -> None:
    root = tmp_path / "source"
    names = ["a.pkl", "b.pkl", "c.pkl"]
    register(database, root, names)
    service = make_service(database, root, ImmediateRunner())
    service.start()
    try:
        service.enqueue_index(job_id="job-normal")
        wait_for(lambda: service.index_status()["job"]["done"] == 3)
        assert service.index_status()["job"] == {"total": 3, "done": 3, "up_to_date": 0}

        recheck = service.enqueue_index(job_id="job-recheck")
        assert recheck["job"] == {"total": 0, "done": 0, "up_to_date": 3}
        assert set(membership(database, "job-recheck").values()) == {"skipped"}

        # Pause first: the runner answers instantly, so a worker could otherwise
        # settle a task before enqueue_index returns and the two assertions below
        # would race against it.
        service.pause()
        rebuilt = service.enqueue_index(force=True, job_id="job-force")
        assert rebuilt["job"] == {"total": 3, "done": 0, "up_to_date": 0}
        # The forced job replaced the previous membership for every battery.
        assert set(membership(database, "job-force").values()) == {"pending"}
        service.resume()
        wait_for(lambda: service.index_status()["job"]["done"] == 3)
        assert service.index_status()["job"] == {"total": 3, "done": 3, "up_to_date": 0}
    finally:
        service.close()

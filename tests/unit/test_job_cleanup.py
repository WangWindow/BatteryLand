"""Queue cleanup selection: terminal states only, both job kinds, idempotent."""

from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import func, select

from batteryland.db.database import Database
from batteryland.db.models import (
    DocumentRow,
    ExecutionRow,
    ExperimentRow,
    ResourceSnapshotRow,
    SchedulerJobRow,
)
from batteryland.scheduler.contract import NodeResources
from batteryland.scheduler.states import CLEAR_ABNORMAL_STATES, CLEAR_FINISHED_STATES
from batteryland.scheduler.store import LocalJobStore

ACTIVE_TRAIN_STATES = ("queued", "starting", "running", "stopping")
ACTIVE_ANALYSIS_STATES = ("queued", "starting", "running", "pausing", "paused")


@pytest.fixture
def database(tmp_path: Path) -> Iterator[Database]:
    database = Database(tmp_path / "platform.sqlite")
    database.initialize()
    yield database
    database.engine.dispose()


def add_train_job(database: Database, identity: str, state: str, order: int) -> None:
    with database.unit_of_work() as unit:
        unit.session.add(
            DocumentRow(
                id=f"doc-{identity}",
                kind="experiment",
                owner_id=identity,
                version=1,
                sha256="0" * 64,
                storage_key=f"key-{identity}",
                payload={},
            )
        )
        unit.session.add(
            ExperimentRow(
                id=identity,
                name=identity,
                state=state,
                draft_document_id=f"doc-{identity}",
            )
        )
        unit.session.flush()
        unit.session.add(
            ExecutionRow(
                experiment_id=identity,
                intent_id=f"intent-{identity}",
                queue_order=order,
                requested_device="cpu",
            )
        )


def add_analysis_job(database: Database, identity: str, state: str) -> None:
    with database.unit_of_work() as unit:
        unit.session.add(SchedulerJobRow(id=identity, kind="analysis_index", state=state))


def cleared(database: Database, identity: str) -> tuple[str | None, str | None]:
    with database.unit_of_work() as unit:
        execution = unit.session.get(ExecutionRow, identity)
        job = unit.session.get(SchedulerJobRow, identity)
        return (
            execution.cleared_at if execution is not None else None,
            job.cleared_at if job is not None else None,
        )


def test_finished_clears_only_succeeded_for_both_kinds(database: Database) -> None:
    add_train_job(database, "train-ok", "succeeded", 1)
    add_train_job(database, "train-failed", "failed", 2)
    add_train_job(database, "train-running", "running", 3)
    add_train_job(database, "train-queued", "queued", 4)
    add_analysis_job(database, "index-ok", "succeeded")
    add_analysis_job(database, "index-failed", "failed")
    add_analysis_job(database, "index-queued", "queued")

    store = LocalJobStore(database.unit_of_work, [])
    assert store.clear(set(CLEAR_FINISHED_STATES)) == {"train": 1, "analysis_index": 1}

    assert cleared(database, "train-ok")[0] is not None
    assert cleared(database, "index-ok")[1] is not None
    for identity in ("train-failed", "train-running", "train-queued"):
        assert cleared(database, identity)[0] is None
    for identity in ("index-failed", "index-queued"):
        assert cleared(database, identity)[1] is None


@pytest.mark.parametrize("state", ["failed", "needs_reconciliation", "stopped", "cancelled"])
def test_abnormal_covers_each_train_terminal_state(database: Database, state: str) -> None:
    add_train_job(database, f"train-{state}", state, 1)

    store = LocalJobStore(database.unit_of_work, [])
    assert store.clear(set(CLEAR_ABNORMAL_STATES)) == {"train": 1, "analysis_index": 0}
    assert cleared(database, f"train-{state}")[0] is not None


@pytest.mark.parametrize("state", ["failed", "cancelled"])
def test_abnormal_covers_analysis_terminal_states(database: Database, state: str) -> None:
    add_analysis_job(database, f"index-{state}", state)

    store = LocalJobStore(database.unit_of_work, [])
    assert store.clear(set(CLEAR_ABNORMAL_STATES)) == {"train": 0, "analysis_index": 1}
    assert cleared(database, f"index-{state}")[1] is not None


def test_resource_snapshot_pruning_runs_once_per_hour(database: Database) -> None:
    store = LocalJobStore(database.unit_of_work, [])
    resources = NodeResources(cpu_percent=1.0)
    store.heartbeat("node", resources)
    with database.unit_of_work() as unit:
        unit.session.add(
            ResourceSnapshotRow(
                node_id="node",
                resources={},
                created_at="2000-01-01T00:00:00+00:00",
            )
        )

    # The next tick is inside the one-hour window, so the old row survives.
    store.heartbeat("node", resources)
    with database.unit_of_work() as unit:
        assert (
            unit.session.scalar(
                select(func.count())
                .select_from(ResourceSnapshotRow)
                .where(ResourceSnapshotRow.created_at == "2000-01-01T00:00:00+00:00")
            )
            == 1
        )

    assert store._snapshots_pruned_at is not None
    store._snapshots_pruned_at -= 60 * 60 + 1
    store.heartbeat("node", resources)
    with database.unit_of_work() as unit:
        assert (
            unit.session.scalar(
                select(func.count())
                .select_from(ResourceSnapshotRow)
                .where(ResourceSnapshotRow.created_at == "2000-01-01T00:00:00+00:00")
            )
            == 0
        )


def test_live_train_states_are_never_cleared(database: Database) -> None:
    for order, state in enumerate(ACTIVE_TRAIN_STATES, start=1):
        add_train_job(database, f"train-{state}", state, order)

    store = LocalJobStore(database.unit_of_work, [])
    assert store.clear(set(CLEAR_FINISHED_STATES | CLEAR_ABNORMAL_STATES)) == {
        "train": 0,
        "analysis_index": 0,
    }
    for state in ACTIVE_TRAIN_STATES:
        assert cleared(database, f"train-{state}")[0] is None


@pytest.mark.parametrize("state", ACTIVE_ANALYSIS_STATES)
def test_live_analysis_states_are_never_cleared(database: Database, state: str) -> None:
    add_analysis_job(database, f"index-{state}", state)

    store = LocalJobStore(database.unit_of_work, [])
    assert store.clear(set(CLEAR_FINISHED_STATES | CLEAR_ABNORMAL_STATES)) == {
        "train": 0,
        "analysis_index": 0,
    }
    assert cleared(database, f"index-{state}")[1] is None


def test_clear_is_idempotent_and_keeps_the_first_timestamp(database: Database) -> None:
    add_train_job(database, "train-ok", "succeeded", 1)
    add_analysis_job(database, "index-ok", "succeeded")
    store = LocalJobStore(database.unit_of_work, [])

    assert store.clear(set(CLEAR_FINISHED_STATES)) == {"train": 1, "analysis_index": 1}
    first = cleared(database, "train-ok")[0]
    assert first is not None

    assert store.clear(set(CLEAR_FINISHED_STATES)) == {"train": 0, "analysis_index": 0}
    assert cleared(database, "train-ok")[0] == first

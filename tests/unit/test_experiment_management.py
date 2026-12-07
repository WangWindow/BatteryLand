from uuid import UUID

import pytest
from sqlalchemy import select

from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.db.database import Database
from batteryland.db.models import DocumentRow, ExperimentRow
from batteryland.experiments.validated import ValidatedExperimentService
from batteryland.experiments.validated_routes import delete as delete_experiment_route
from batteryland.provider.registry import load_provider


def seed_experiment(database: Database, identity: str, state: str = "draft") -> None:
    with database.unit_of_work() as unit:
        document = unit.documents.publish("experiment_draft", identity, 1, {"native_config": {}})
        unit.experiments.add(
            identity,
            {"name": "management test", "kind": "train"},
            document.id,
            {
                "split_document_id": document.id,
                "source_split_document_id": None,
                "target_split_document_id": None,
                "checkpoint_id": None,
            },
            {
                "source_id": None,
                "split_id": None,
                "model_type": None,
                "task_type": None,
                "requested_device": "auto",
                "source_domain": None,
                "target_domain": None,
            },
        )
    if state != "draft":
        with database.engine.begin() as connection:
            connection.exec_driver_sql(
                "UPDATE experiments SET state = ? WHERE id = ?", (state, identity)
            )


def test_delete_removes_a_draft_experiment(tmp_path):
    database = Database(tmp_path / "platform.sqlite")
    database.initialize()
    seed_experiment(database, "draft-experiment")
    service = ValidatedExperimentService(
        database.unit_of_work, "", None, provider=load_provider(Settings(data_dir=tmp_path))
    )

    service.delete("draft-experiment")

    with database.unit_of_work() as unit, pytest.raises(DomainError, match="not found"):
        unit.experiments.get("draft-experiment")
    database.engine.dispose()


def test_delete_removes_owned_draft_versions_and_keeps_other_documents(tmp_path):
    database = Database(tmp_path / "platform.sqlite")
    database.initialize()
    with database.unit_of_work() as unit:
        draft_v1 = unit.documents.publish("experiment_draft", "experiment", 1, {"revision": 1})
        draft_v2 = unit.documents.publish("experiment_draft", "experiment", 2, {"revision": 2})
        split_document = unit.documents.publish("split", "split-owner", 1, {"train": []})
        result_document = unit.documents.publish("result", "experiment", 1, {"best_epoch": 3})
        other_draft = unit.documents.publish("experiment_draft", "other-experiment", 1, {})
        unit.experiments.add(
            "experiment",
            {"name": "delete documents", "kind": "train"},
            draft_v1.id,
            {
                "split_document_id": split_document.id,
                "source_split_document_id": None,
                "target_split_document_id": None,
                "checkpoint_id": None,
            },
            {
                "source_id": None,
                "split_id": None,
                "model_type": None,
                "task_type": None,
                "requested_device": "auto",
                "source_domain": None,
                "target_domain": None,
            },
        )
        row = unit.session.get(ExperimentRow, "experiment")
        assert row is not None
        row.frozen_document_id = draft_v2.id
        row.state = "succeeded"

    service = ValidatedExperimentService(
        database.unit_of_work, "", None, provider=load_provider(Settings(data_dir=tmp_path))
    )
    service.delete("experiment")

    with database.unit_of_work() as unit:
        remaining = set(unit.session.scalars(select(DocumentRow.id)))
    assert draft_v1.id not in remaining
    assert draft_v2.id not in remaining
    assert {split_document.id, result_document.id, other_draft.id} <= remaining
    database.engine.dispose()


def test_delete_rejects_an_active_experiment(tmp_path):
    database = Database(tmp_path / "platform.sqlite")
    database.initialize()
    seed_experiment(database, "running-experiment", "running")
    service = ValidatedExperimentService(
        database.unit_of_work, "", None, provider=load_provider(Settings(data_dir=tmp_path))
    )

    with pytest.raises(DomainError, match="Active experiment cannot be deleted") as error:
        service.delete("running-experiment")

    assert error.value.symbol == "resource_in_use"
    with database.unit_of_work() as unit:
        assert unit.experiments.get("running-experiment")["state"] == "running"
    database.engine.dispose()


def test_delete_route_returns_a_deleted_result(tmp_path):
    identity = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    database = Database(tmp_path / "platform.sqlite")
    database.initialize()
    seed_experiment(database, identity)
    service = ValidatedExperimentService(
        database.unit_of_work, "", None, provider=load_provider(Settings(data_dir=tmp_path))
    )

    response = delete_experiment_route(UUID(identity), service)

    assert response == {"data": {"deleted": True}}
    with database.unit_of_work() as unit, pytest.raises(DomainError, match="not found"):
        unit.experiments.get(identity)
    database.engine.dispose()

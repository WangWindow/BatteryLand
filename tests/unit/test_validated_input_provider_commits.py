"""Validated inputs expose the provider revisions the host must retain."""

from pathlib import Path

from batteryland.db.database import Database


def add_validated_input(units, identity: str, provider_commit: str) -> None:
    with units() as unit:
        document = unit.documents.publish(
            "experiment_draft",
            identity,
            1,
            {"native_config": {}, "bindings": {}},
        )
        unit.experiments.add(
            identity,
            {"name": identity, "kind": "train"},
            document.id,
            {
                "split_document_id": None,
                "federated_split_id": None,
                "source_split_document_id": None,
                "target_split_document_id": None,
                "checkpoint_id": None,
            },
            {
                "source_id": None,
                "split_id": None,
                "model_type": None,
                "task_type": None,
                "requested_device": None,
                "source_domain": None,
                "target_domain": None,
            },
        )
        unit.validated_inputs.add(
            identity,
            1,
            {
                "config_text": "",
                "split_text": "",
                "split_id": None,
                "split_version": None,
                "federated_split_id": None,
                "config_sha256": "a" * 64,
                "split_sha256": "b" * 64,
                "config": {},
                "split": {"dataset": "demo", "train": [], "val": [], "test": []},
                "receipt": {},
                "provider_commit": provider_commit,
                "checkpoint_bundle_id": None,
            },
        )


def test_provider_commits_are_distinct_and_skip_blank_values(tmp_path: Path):
    database = Database(tmp_path / "platform.sqlite")
    database.initialize()
    try:
        add_validated_input(database.unit_of_work, "one", "rev-a")
        add_validated_input(database.unit_of_work, "two", "rev-b")
        add_validated_input(database.unit_of_work, "three", "rev-a")
        add_validated_input(database.unit_of_work, "four", "")
        add_validated_input(database.unit_of_work, "five", "   ")
        with database.unit_of_work() as unit:
            assert unit.validated_inputs.provider_commits() == {"rev-a", "rev-b"}
    finally:
        database.engine.dispose()


def test_provider_commits_is_empty_without_validated_inputs(tmp_path: Path):
    database = Database(tmp_path / "platform.sqlite")
    database.initialize()
    try:
        with database.unit_of_work() as unit:
            assert unit.validated_inputs.provider_commits() == set()
    finally:
        database.engine.dispose()

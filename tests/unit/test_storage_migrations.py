"""Dry-run migration proposals: finished experiments only, references respected, no writes."""

from __future__ import annotations

import hashlib
import json
import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

from typer.testing import CliRunner

from batteryland.app.config import Settings
from batteryland.app.main import app
from batteryland.db.database import Database
from batteryland.storage.migrations import build_proposals
from batteryland.storage.report import build_report, read_database
from batteryland.storage.roots import StorageRoots


def add_experiment(units, identity: str) -> str:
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
        unit.experiments.enqueue(identity, 1, document.id, "cpu", f"intent-{identity}")
        return document.id


def build_fixture(data_dir: Path, *, now: datetime) -> StorageRoots:
    database = Database(data_dir / "platform.sqlite")
    database.initialize()
    try:
        add_experiment(database.unit_of_work, "finished")
        add_experiment(database.unit_of_work, "running")
        with database.engine.begin() as connection:
            connection.exec_driver_sql(
                "UPDATE experiments SET state = 'succeeded' WHERE id = 'finished'"
            )
            connection.exec_driver_sql(
                "UPDATE experiments SET state = 'running' WHERE id = 'running'"
            )
        with database.unit_of_work() as unit:
            unit.experiments.update_execution(
                "running",
                {"prepared": {"workspace": str(data_dir / "workspaces" / "fp-referenced")}},
            )
    finally:
        database.engine.dispose()

    (data_dir / "experiments" / "finished" / "workspace").mkdir(parents=True)
    (data_dir / "experiments" / "finished" / "data-pool").mkdir()
    (data_dir / "experiments" / "finished" / "inputs" / "pretrain").mkdir(parents=True)
    (data_dir / "experiments" / "finished" / "runs" / "empty-run").mkdir(parents=True)
    (data_dir / "experiments" / "running" / "workspace").mkdir(parents=True)
    (data_dir / "workspaces" / "fp-referenced").mkdir(parents=True)
    (data_dir / "workspaces" / "fp-unreferenced").mkdir()
    (data_dir / "workspaces" / ".tmp-new").mkdir()
    (data_dir / "workspaces" / ".tmp-old").mkdir()
    (data_dir / "workspaces" / ".tmp-old" / "partial.txt").write_text("partial")
    old = (now - timedelta(days=2)).timestamp()
    os.utime(data_dir / "workspaces" / ".tmp-old", (old, old))
    (data_dir / "inputs" / "legacy-experiment").mkdir(parents=True)
    return StorageRoots(data_dir)


def test_finished_experiment_empty_directories_are_proposed(tmp_path: Path) -> None:
    now = datetime(2026, 1, 10, 12, tzinfo=UTC)
    roots = build_fixture(tmp_path / "var", now=now)

    with read_database(roots.database) as connection:
        proposals = build_proposals(roots, connection, now=now)

    by_kind: dict[str, set[str]] = {}
    for proposal in proposals:
        by_kind.setdefault(proposal.kind, set()).add(proposal.subject)

    assert {
        "experiments/finished/workspace",
        "experiments/finished/data-pool",
        "experiments/finished/inputs/pretrain",
        "experiments/finished/runs/empty-run",
    } <= by_kind["empty_experiment_directory"]
    assert "experiments/running/workspace" not in by_kind["empty_experiment_directory"]
    assert all(proposal.reason for proposal in proposals)


def test_workspace_references_and_temporary_age_are_respected(tmp_path: Path) -> None:
    now = datetime(2026, 1, 10, 12, tzinfo=UTC)
    roots = build_fixture(tmp_path / "var", now=now)

    with read_database(roots.database) as connection:
        proposals = build_proposals(roots, connection, now=now)

    by_kind: dict[str, set[str]] = {}
    for proposal in proposals:
        by_kind.setdefault(proposal.kind, set()).add(proposal.subject)

    assert "workspaces/fp-unreferenced" in by_kind["workspace_unreferenced"]
    assert "workspaces/fp-referenced" not in by_kind["workspace_unreferenced"]
    assert by_kind["workspace_temp_leftover"] == {"workspaces/.tmp-old"}
    assert by_kind["legacy_receipts_directory"] == {"inputs"}


def test_report_carries_the_same_proposals_as_findings(tmp_path: Path) -> None:
    now = datetime(2026, 1, 10, 12, tzinfo=UTC)
    roots = build_fixture(tmp_path / "var", now=now)
    with read_database(roots.database) as connection:
        expected = {proposal.subject for proposal in build_proposals(roots, connection, now=now)}

    report = build_report(roots.data_dir, now=now)

    findings = {record.subject for record in report.records if record.kind == "migration_proposal"}
    assert expected == findings
    proposal = next(record for record in report.records if record.kind == "migration_proposal")
    assert proposal.data["kind"] in {
        "empty_experiment_directory",
        "workspace_temp_leftover",
        "workspace_unreferenced",
        "legacy_receipts_directory",
    }


def snapshot(data_dir: Path) -> tuple[list[str], str]:
    paths = sorted(
        path.relative_to(data_dir).as_posix()
        for path in data_dir.rglob("*")
        if "__pycache__" not in path.parts
    )
    digest = hashlib.sha256((data_dir / "platform.sqlite").read_bytes()).hexdigest()
    return paths, digest


def test_dry_run_creates_moves_and_deletes_nothing(tmp_path: Path) -> None:
    now = datetime(2026, 1, 10, 12, tzinfo=UTC)
    data_dir = tmp_path / "var"
    build_fixture(data_dir, now=now)
    before = snapshot(data_dir)

    runner = CliRunner()
    result = runner.invoke(
        app,
        ["storage", "migrate", "--dry-run", "--data-dir", str(data_dir)],
    )

    assert result.exit_code == 0, result.output + result.stderr
    assert "迁移提案" in result.output
    assert "不会修改数据目录" in result.output
    assert snapshot(data_dir) == before

    typed = runner.invoke(
        app,
        ["storage", "migrate", "--dry-run", "--data-dir", str(data_dir), "--json"],
    )
    assert typed.exit_code == 0, typed.output + typed.stderr
    payload = json.loads(typed.output)
    assert payload["dry_run"] is True
    assert payload["data_dir"] == str(data_dir.resolve())
    assert any(item["kind"] == "workspace_temp_leftover" for item in payload["proposals"])
    assert snapshot(data_dir) == before


def test_migrate_without_dry_run_refuses_and_changes_nothing(tmp_path: Path) -> None:
    now = datetime(2026, 1, 10, 12, tzinfo=UTC)
    data_dir = tmp_path / "var"
    build_fixture(data_dir, now=now)
    before = snapshot(data_dir)

    runner = CliRunner()
    result = runner.invoke(app, ["storage", "migrate", "--data-dir", str(data_dir)])

    assert result.exit_code == 1
    assert "dry-run" in (result.output + result.stderr)
    assert snapshot(data_dir) == before


def test_settings_default_log_directory_still_matches_the_registry(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path)

    assert settings.log_directory == StorageRoots(tmp_path).logs

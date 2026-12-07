"""Publishing a result document does not duplicate its metrics into ``metrics``."""

from pathlib import Path

from sqlalchemy import func, select

from batteryland.db.database import Database
from batteryland.db.models import ExperimentRow, MetricRow


def test_publish_keeps_final_metrics_only_in_the_result_document(tmp_path: Path) -> None:
    database = Database(tmp_path / "platform.sqlite")
    database.initialize()
    try:
        with database.unit_of_work() as unit:
            draft = unit.documents.publish("experiment_draft", "owner", 1, {})
            unit.session.add(ExperimentRow(id="owner", name="owner", draft_document_id=draft.id))
            unit.session.flush()
            document = unit.documents.publish("result", "owner", 1, {"metrics": []})
            artifact = unit.artifacts.add(
                {
                    "experiment_id": "owner",
                    "component_id": None,
                    "origin": "provider_process",
                    "kind": "result",
                    "name": "best_result.json",
                    "relative_key": "experiments/owner/runs/run/best_result.json",
                    "sha256": "0" * 64,
                    "size": 1,
                    "availability": "available",
                    "is_directory": False,
                }
            )
            unit.results.publish(
                "owner",
                document.id,
                artifact["id"],
                1,
                [{"epoch": None, "stage": "train", "name": "mape", "value": 0.1}],
            )
        with database.unit_of_work() as unit:
            assert unit.session.scalar(select(func.count()).select_from(MetricRow)) == 0
    finally:
        database.engine.dispose()

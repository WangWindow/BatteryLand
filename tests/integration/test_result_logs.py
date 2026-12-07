import base64
import json
from uuid import uuid4

from batteryland.db.models import ExecutionRow, ExperimentRow


def test_log_cursor_for_a_changed_source_is_cursor_invalid(client, settings) -> None:
    identity = str(uuid4())
    directory = f"experiments/{identity}/runs/run"
    log_path = settings.data_dir / directory / "train.log"
    log_path.parent.mkdir(parents=True)
    log_path.write_text("first line\n")

    with client.app.state.container.database.unit_of_work() as unit:
        document = unit.documents.publish("experiment_draft", identity, 1, {})
        unit.experiments.add(
            identity,
            {"name": "logs", "kind": "train"},
            document.id,
            {
                "split_document_id": None,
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
        row = unit.session.get(ExperimentRow, identity)
        assert row is not None
        row.state = "running"
        row.frozen_document_id = document.id
        unit.session.add(
            ExecutionRow(
                experiment_id=identity,
                intent_id=str(uuid4()),
                queue_order=1,
                requested_device="cpu",
                prepared={"directory_ref": directory},
            )
        )

    cursor = base64.urlsafe_b64encode(
        json.dumps(
            {
                "v": 1,
                "experiment": identity,
                "stream": "train",
                "source": "0:0",
                "offset": 0,
                "hash": "0" * 64,
            }
        ).encode()
    ).decode()
    response = client.get(
        f"/api/v1/experiments/{identity}/logs",
        params={"stream": "train", "cursor": cursor},
    )

    assert response.status_code == 409, response.text
    assert response.json()["data"]["error"] == "cursor_invalid"

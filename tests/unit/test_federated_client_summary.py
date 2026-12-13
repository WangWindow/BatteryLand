"""The local federated client summary: fields, round history and final block."""

from __future__ import annotations

import json
from pathlib import Path

from batteryland_federated.client.session import RoundRecord, SessionOutcome
from batteryland_federated.client.summary import SUMMARY_FILE, summary_document, write_summary


def test_completed_outcome_records_every_local_round(tmp_path: Path) -> None:
    outcome = SessionOutcome(
        "completed",
        best_round=2,
        rounds=(
            RoundRecord(1, 4, {"loss": 1.5}, 0.25),
            RoundRecord(2, 3, {"loss": 0.75, "mape": 0.1}, 0.5),
        ),
    )
    target = write_summary(
        tmp_path / SUMMARY_FILE,
        outcome,
        client="site-a",
        room="room-1",
    )

    document = json.loads(target.read_text(encoding="utf-8"))
    assert document == {
        "client": "site-a",
        "room": "room-1",
        "status": "completed",
        "best_round": 2,
        "rounds_trained": 2,
        "failure": None,
        "detail": "",
        "rounds": [
            {"round": 1, "samples": 4, "metrics": {"loss": 1.5}, "seconds": 0.25},
            {"round": 2, "samples": 3, "metrics": {"loss": 0.75, "mape": 0.1}, "seconds": 0.5},
        ],
        "final": None,
    }
    assert not list(tmp_path.glob("*.tmp"))


def test_completed_outcome_records_the_final_evaluation(tmp_path: Path) -> None:
    outcome = SessionOutcome(
        "completed",
        best_round=1,
        rounds=(RoundRecord(1, 4, {"loss": 1.5}, 0.25),),
        final_round=2,
        final_metrics={"val_mape": 0.1, "test_mape": 0.2},
    )

    document = summary_document(outcome, client="site-a", room="room-1")

    assert document["final"] == {
        "round": 2,
        "metrics": {"val_mape": 0.1, "test_mape": 0.2},
    }


def test_failed_outcome_keeps_reason_detail_and_finished_rounds(tmp_path: Path) -> None:
    outcome = SessionOutcome(
        "failed",
        failure="too_few_updates",
        detail="第 1 轮只收到 1 份更新",
        rounds=(RoundRecord(1, 2, {"loss": 3.0}, 0.125),),
    )

    document = summary_document(outcome, client="site-b", room="room-2")

    assert document["status"] == "failed"
    assert document["best_round"] is None
    assert document["rounds_trained"] == 1
    assert document["failure"] == "too_few_updates"
    assert document["detail"] == "第 1 轮只收到 1 份更新"
    assert document["rounds"] == [
        {"round": 1, "samples": 2, "metrics": {"loss": 3.0}, "seconds": 0.125}
    ]
    assert document["final"] is None

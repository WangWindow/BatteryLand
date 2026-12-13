"""The local summary a client writes after its room session ends.

The platform returns the aggregate result; a client keeps this file beside its
run so an operator can see what this machine actually did: which rounds it
trained, how many samples each used and the local metrics it uploaded.  The
writer is torch-free, so the backend can test it without a training
environment.
"""

from __future__ import annotations

import json
from pathlib import Path

from batteryland_federated.client.session import SessionOutcome

SUMMARY_FILE = "federated-client.json"


def summary_document(
    outcome: SessionOutcome,
    *,
    client: str,
    room: str,
) -> dict[str, object]:
    """Return the JSON-ready local summary for one session outcome."""
    final = None
    if outcome.final_metrics is not None:
        if outcome.final_round is None:
            raise ValueError("A final evaluation must record the model's round")
        final = {
            "round": outcome.final_round,
            "metrics": {name: float(value) for name, value in outcome.final_metrics.items()},
        }
    return {
        "client": client,
        "room": room,
        "status": outcome.status,
        "best_round": outcome.best_round,
        "rounds_trained": len(outcome.rounds),
        "failure": outcome.failure,
        "detail": outcome.detail,
        "rounds": [
            {
                "round": record.round,
                "samples": record.samples,
                "metrics": {name: float(value) for name, value in record.metrics.items()},
                "seconds": float(record.seconds),
            }
            for record in outcome.rounds
        ],
        "final": final,
    }


def write_summary(
    path: Path,
    outcome: SessionOutcome,
    *,
    client: str,
    room: str,
) -> Path:
    """Atomically write ``federated-client.json`` and return its path."""
    target = Path(path)
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = target.with_name(target.name + ".tmp")
    temporary.write_text(
        json.dumps(
            summary_document(outcome, client=client, room=room),
            ensure_ascii=False,
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    temporary.replace(target)
    return target

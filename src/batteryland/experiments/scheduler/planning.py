"""Pure admission planning for one scheduler pass.

The planner is deliberately small: queue order decides who asks first, a job that
cannot fit is skipped so it never blocks the rest of the queue, and a per-pass
ledger reserves the slots allocated earlier in the same pass.  There is no
preemption, prediction or fair-share here; those belong to a later, explicit
feature if they are ever needed.
"""

from dataclasses import dataclass
from typing import Any

from batteryland.db.contracts import Record

DEFAULT_MAX_JOBS_PER_GPU = 1
DEFAULT_MIN_FREE_BYTES = 2 * 1024**3


@dataclass(frozen=True)
class PlanningConfig:
    max_jobs_per_gpu: int = DEFAULT_MAX_JOBS_PER_GPU
    min_free_bytes: int = DEFAULT_MIN_FREE_BYTES


def _device(gpu: dict[str, Any]) -> str:
    return f"cuda:{gpu['cuda_index']}"


def plan(
    candidates: list[Record],
    snapshot: Record,
    occupancy: dict[str, int],
    config: PlanningConfig,
) -> list[tuple[Record, str]]:
    """Return the (candidate, device) pairs admitted in this pass.

    ``candidates`` must already be in queue order.  ``occupancy`` counts jobs
    that are already active per device; the planner copies it and adds one slot
    for every admission so later candidates see the reservations.
    """
    ledger = dict(occupancy)
    gpus = [
        gpu
        for gpu in snapshot.get("gpus", [])
        if isinstance(gpu.get("cuda_index"), int) and isinstance(gpu.get("free_bytes"), int)
    ]
    admitted: list[tuple[Record, str]] = []
    for candidate in candidates:
        requested = candidate.get("requested_device")
        if not isinstance(requested, str):
            continue
        eligible = [
            gpu
            for gpu in gpus
            if gpu["free_bytes"] >= config.min_free_bytes
            and ledger.get(_device(gpu), 0) < config.max_jobs_per_gpu
        ]
        if requested == "auto":
            if not eligible:
                continue
            # Most free memory first; ties go to the lowest logical index.
            chosen = min(eligible, key=lambda gpu: (-gpu["free_bytes"], gpu["cuda_index"]))
        else:
            chosen = next((gpu for gpu in eligible if _device(gpu) == requested), None)
            if chosen is None:
                continue
        device = _device(chosen)
        admitted.append((candidate, device))
        ledger[device] = ledger.get(device, 0) + 1
    return admitted

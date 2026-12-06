"""Pure admission planning for one scheduler pass.

The planner is deliberately small: queue order decides who asks first, a job that
cannot fit is skipped so it never blocks the rest of the queue, and a per-pass
ledger reserves the slots allocated earlier in the same pass.  There is no
preemption, prediction or fair-share here; those belong to a later, explicit
feature if they are ever needed.
"""

from dataclasses import dataclass

from batteryland.scheduler.contract import (
    DEFAULT_MAX_JOBS_PER_CPU,
    DEFAULT_MAX_JOBS_PER_GPU,
    DEFAULT_MIN_FREE_BYTES,
    GpuResources,
    NodeResources,
    ResourceRequest,
)


@dataclass(frozen=True)
class PlanningConfig:
    max_jobs_per_gpu: int = DEFAULT_MAX_JOBS_PER_GPU
    min_free_bytes: int = DEFAULT_MIN_FREE_BYTES
    max_jobs_per_cpu: int = DEFAULT_MAX_JOBS_PER_CPU


def _device(gpu: GpuResources) -> str:
    return f"cuda:{gpu.cuda_index}"


def plan(
    candidates: list[ResourceRequest],
    snapshot: NodeResources,
    occupancy: dict[str, int],
    config: PlanningConfig,
) -> list[tuple[ResourceRequest, str]]:
    """Return the (request, device) pairs admitted in this pass.

    ``candidates`` must already be in queue order.  ``occupancy`` counts jobs
    that are already active per device; the planner copies it and adds the
    request's slots for every admission so later candidates see the reservations.
    """
    ledger = dict(occupancy)
    gpus = [
        gpu
        for gpu in snapshot.gpus
        if isinstance(gpu.cuda_index, int) and isinstance(gpu.free_bytes, int)
    ]
    admitted: list[tuple[ResourceRequest, str]] = []
    for candidate in candidates:
        if candidate.requested_device == "cpu":
            used = ledger.get("cpu", 0)
            if used + candidate.slots <= config.max_jobs_per_cpu:
                admitted.append((candidate, "cpu"))
                ledger["cpu"] = used + candidate.slots
            continue
        eligible = [
            gpu
            for gpu in gpus
            if gpu.free_bytes >= max(config.min_free_bytes, candidate.min_free_bytes)
            and ledger.get(_device(gpu), 0) + candidate.slots <= config.max_jobs_per_gpu
        ]
        if candidate.requested_device == "auto":
            if not eligible:
                continue
            # Most free memory first; ties go to the lowest logical index.
            chosen = min(eligible, key=lambda gpu: (-gpu.free_bytes, gpu.cuda_index))
        else:
            chosen = next(
                (gpu for gpu in eligible if _device(gpu) == candidate.requested_device), None
            )
            if chosen is None:
                continue
        device = _device(chosen)
        admitted.append((candidate, device))
        ledger[device] = ledger.get(device, 0) + candidate.slots
    return admitted

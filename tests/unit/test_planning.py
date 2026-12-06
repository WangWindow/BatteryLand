"""The pure admission planner: queue order, reserved slots and skip-ahead."""

from batteryland.scheduler.contract import GpuResources, NodeResources, ResourceRequest
from batteryland.scheduler.planning import PlanningConfig, plan

GIB = 1024**3
CONFIG = PlanningConfig(max_jobs_per_gpu=1, min_free_bytes=1 * GIB)


def gpu(index: int, free: int) -> GpuResources:
    return GpuResources(
        cuda_index=index,
        uuid=f"GPU-{index}",
        total_bytes=free,
        free_bytes=free,
    )


def snapshot(*gpus: GpuResources) -> NodeResources:
    return NodeResources(gpus=gpus)


def candidate(identity: str, device: str) -> ResourceRequest:
    return ResourceRequest(kind=identity, requested_device=device, min_free_bytes=0)


def test_auto_breaks_ties_by_the_lowest_index():
    admitted = plan(
        [candidate("a", "auto"), candidate("b", "auto")],
        snapshot(gpu(0, 4 * GIB), gpu(1, 4 * GIB)),
        {},
        CONFIG,
    )

    assert [(request.kind, device) for request, device in admitted] == [
        ("a", "cuda:0"),
        ("b", "cuda:1"),
    ]


def test_auto_prefers_the_gpu_with_most_free_memory():
    admitted = plan(
        [candidate("a", "auto")],
        snapshot(gpu(0, 2 * GIB), gpu(1, 6 * GIB)),
        {},
        CONFIG,
    )

    assert admitted[0][1] == "cuda:1"


def test_a_pinned_job_keeps_first_refusal_on_its_gpu():
    admitted = plan(
        [candidate("pinned", "cuda:1"), candidate("auto", "auto")],
        snapshot(gpu(0, 8 * GIB), gpu(1, 4 * GIB)),
        {},
        CONFIG,
    )

    assert [(request.kind, device) for request, device in admitted] == [
        ("pinned", "cuda:1"),
        ("auto", "cuda:0"),
    ]


def test_slot_occupancy_reserves_earlier_admissions_in_the_same_pass():
    admitted = plan(
        [
            candidate("pinned", "cuda:1"),
            candidate("first-auto", "auto"),
            candidate("second", "auto"),
        ],
        snapshot(gpu(0, 8 * GIB), gpu(1, 4 * GIB)),
        {},
        CONFIG,
    )

    assert [(request.kind, device) for request, device in admitted] == [
        ("pinned", "cuda:1"),
        ("first-auto", "cuda:0"),
    ]


def test_a_job_that_does_not_fit_is_skipped_without_head_of_line_blocking():
    admitted = plan(
        [candidate("too-small", "cuda:0"), candidate("fits", "auto")],
        snapshot(gpu(0, GIB // 2), gpu(1, 8 * GIB)),
        {},
        CONFIG,
    )

    assert [(request.kind, device) for request, device in admitted] == [("fits", "cuda:1")]


def test_occupancy_above_the_limit_blocks_the_gpu():
    admitted = plan(
        [candidate("a", "auto")],
        snapshot(gpu(0, 8 * GIB)),
        {"cuda:0": 1},
        CONFIG,
    )

    assert admitted == []


def test_memory_floor_and_slot_ceiling_admit_up_to_the_limit():
    config = PlanningConfig(max_jobs_per_gpu=2, min_free_bytes=4 * GIB)

    admitted = plan(
        [candidate("a", "auto"), candidate("b", "auto"), candidate("c", "auto")],
        snapshot(gpu(0, 8 * GIB)),
        {},
        config,
    )

    assert [request.kind for request, _ in admitted] == ["a", "b"]


def test_cpu_requests_use_their_own_slot_pool():
    admitted = plan(
        [candidate("cpu-a", "cpu"), candidate("cpu-b", "cpu")],
        snapshot(),
        {},
        CONFIG,
    )

    assert [(request.kind, device) for request, device in admitted] == [("cpu-a", "cpu")]

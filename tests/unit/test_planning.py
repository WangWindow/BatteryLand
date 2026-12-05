"""The pure admission planner: queue order, reserved slots and skip-ahead."""

from batteryland.experiments.scheduler.planning import PlanningConfig, plan

GIB = 1024**3
CONFIG = PlanningConfig(max_jobs_per_gpu=1, min_free_bytes=1 * GIB)


def gpu(index: int, free: int) -> dict:
    return {"cuda_index": index, "uuid": f"GPU-{index}", "free_bytes": free}


def candidate(identity: str, device: str) -> dict:
    return {"id": identity, "requested_device": device}


def test_auto_breaks_ties_by_the_lowest_index():
    snapshot = {"gpus": [gpu(0, 4 * GIB), gpu(1, 4 * GIB)]}

    admitted = plan(
        [candidate("a", "auto"), candidate("b", "auto")],
        snapshot,
        {},
        CONFIG,
    )

    assert [(item["id"], device) for item, device in admitted] == [
        ("a", "cuda:0"),
        ("b", "cuda:1"),
    ]


def test_auto_prefers_the_gpu_with_most_free_memory():
    snapshot = {"gpus": [gpu(0, 2 * GIB), gpu(1, 6 * GIB)]}

    admitted = plan([candidate("a", "auto")], snapshot, {}, CONFIG)

    assert admitted[0][1] == "cuda:1"


def test_a_pinned_job_keeps_first_refusal_on_its_gpu():
    snapshot = {"gpus": [gpu(0, 8 * GIB), gpu(1, 4 * GIB)]}

    admitted = plan(
        [candidate("pinned", "cuda:1"), candidate("auto", "auto")],
        snapshot,
        {},
        CONFIG,
    )

    assert [(item["id"], device) for item, device in admitted] == [
        ("pinned", "cuda:1"),
        ("auto", "cuda:0"),
    ]


def test_slot_occupancy_reserves_earlier_admissions_in_the_same_pass():
    snapshot = {"gpus": [gpu(0, 8 * GIB), gpu(1, 4 * GIB)]}

    admitted = plan(
        [
            candidate("pinned", "cuda:1"),
            candidate("first-auto", "auto"),
            candidate("second", "auto"),
        ],
        snapshot,
        {},
        CONFIG,
    )

    assert [(item["id"], device) for item, device in admitted] == [
        ("pinned", "cuda:1"),
        ("first-auto", "cuda:0"),
    ]


def test_a_job_that_does_not_fit_is_skipped_without_head_of_line_blocking():
    snapshot = {"gpus": [gpu(0, GIB // 2), gpu(1, 8 * GIB)]}

    admitted = plan(
        [candidate("too-small", "cuda:0"), candidate("fits", "auto")],
        snapshot,
        {},
        CONFIG,
    )

    assert [(item["id"], device) for item, device in admitted] == [("fits", "cuda:1")]


def test_occupancy_above_the_limit_blocks_the_gpu():
    snapshot = {"gpus": [gpu(0, 8 * GIB)]}

    admitted = plan([candidate("a", "auto")], snapshot, {"cuda:0": 1}, CONFIG)

    assert admitted == []


def test_memory_floor_and_slot_ceiling_admit_up_to_the_limit():
    snapshot = {"gpus": [gpu(0, 8 * GIB)]}
    config = PlanningConfig(max_jobs_per_gpu=2, min_free_bytes=4 * GIB)

    admitted = plan(
        [candidate("a", "auto"), candidate("b", "auto"), candidate("c", "auto")],
        snapshot,
        {},
        config,
    )

    assert [item["id"] for item, _ in admitted] == ["a", "b"]

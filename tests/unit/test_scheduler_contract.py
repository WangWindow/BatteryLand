"""The scheduler's transport-neutral records reject impossible requests early."""

import pytest

from batteryland.scheduler.contract import (
    DEFAULT_MIN_FREE_BYTES,
    Allocation,
    GpuResources,
    JobProgressRecord,
    NodeResources,
    ResourceRequest,
)


@pytest.mark.parametrize("device", ["auto", "cpu", "cuda:0", "cuda:3"])
def test_resource_request_accepts_supported_devices(device: str) -> None:
    request = ResourceRequest(kind="train", requested_device=device)

    assert request.requested_device == device
    assert request.gpu is (device != "cpu")
    assert request.slots == 1
    assert request.min_free_bytes == DEFAULT_MIN_FREE_BYTES


@pytest.mark.parametrize("device", ["gpu", "cuda:", "cuda:-1", "CUDA:0", "", None])
def test_resource_request_rejects_unknown_devices(device) -> None:
    with pytest.raises(ValueError):
        ResourceRequest(kind="train", requested_device=device)


@pytest.mark.parametrize(
    "kwargs",
    [
        {"kind": ""},
        {"kind": "train", "slots": 0},
        {"kind": "train", "slots": -1},
        {"kind": "train", "min_free_bytes": -1},
        {"kind": "train", "priority": "high"},
        {"kind": "train", "queue_order": -1},
    ],
)
def test_resource_request_rejects_invalid_numbers(kwargs) -> None:
    with pytest.raises(ValueError):
        ResourceRequest(**kwargs)


def test_allocation_requires_identity_device_and_lease() -> None:
    allocation = Allocation(
        job_id="job-1",
        node_id="node-1",
        device="cuda:1",
        lease_id="lease-1",
        granted_at="2026-01-01T00:00:00Z",
    )
    assert allocation.device == "cuda:1"

    with pytest.raises(ValueError):
        Allocation(
            job_id="job-1",
            node_id="node-1",
            device="gpu0",
            lease_id="lease-1",
            granted_at="2026-01-01T00:00:00Z",
        )
    with pytest.raises(ValueError):
        Allocation(
            job_id="",
            node_id="node-1",
            device="cpu",
            lease_id="lease-1",
            granted_at="2026-01-01T00:00:00Z",
        )


def test_node_resources_round_trip_keeps_memory_utilisation_and_slots() -> None:
    resources = NodeResources(
        cpu_percent=7.5,
        memory_total=64,
        memory_available=32,
        gpus=(
            GpuResources(
                cuda_index=0,
                uuid="GPU-0",
                total_bytes=100,
                free_bytes=60,
                used_bytes=40,
                utilization_percent=12.0,
                process_pids=(7, 8),
                slots_total=2,
                slots_used=1,
            ),
        ),
        reason=None,
    )

    record = resources.to_record()
    restored = NodeResources.from_record(record)

    assert restored == resources
    assert record["gpus"][0]["total_bytes"] == 100
    assert record["gpus"][0]["free_bytes"] == 60
    assert record["gpus"][0]["memory_used_bytes"] == 40
    assert record["gpus"][0]["utilization_percent"] == 12.0
    assert record["gpus"][0]["slots_total"] == 2
    assert record["gpus"][0]["slots_used"] == 1


def test_malformed_gpu_entries_are_ignored_instead_of_hiding_the_host() -> None:
    resources = NodeResources.from_record(
        {
            "cpu_percent": 1,
            "gpus": [
                {"cuda_index": 0, "free_bytes": 10, "total_bytes": 20},
                {"cuda_index": -1, "free_bytes": 10},
                "not-a-gpu",
            ],
            "reason": "one bad entry",
        }
    )

    assert len(resources.gpus) == 1
    assert resources.gpus[0].cuda_index == 0
    assert resources.reason == "one bad entry"


def test_job_progress_round_trips_unknown_counters() -> None:
    progress = JobProgressRecord(
        analyzed=1, failed=2, pending=3, total=6, job_done=4, extra={"x": 9}
    )

    restored = JobProgressRecord.from_record(progress.to_record())

    assert restored is not None
    assert restored.analyzed == 1
    assert restored.total == 6
    assert restored.extra == {"x": 9}

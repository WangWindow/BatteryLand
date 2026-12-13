from typing import Any

from batteryland.experiments.training.training_executor import TrainingJobExecutor
from batteryland.scheduler.contract import (
    GpuResources,
    JobRecord,
    NodeResources,
    ResourceRequest,
)


class TrainingStub:
    def __init__(self) -> None:
        self.alive = True
        self.receipt: dict[str, Any] = {"pid": 123}

    def status(self, experiment_id: str) -> dict[str, Any]:
        return {
            "receipt": self.receipt,
            "observation": {
                "identity_matches": True,
                "alive": self.alive,
                "exit_code": None if self.alive else 0,
                "provider_status": "running" if self.alive else "completed",
            },
        }

    def outputs(self, experiment_id: str) -> dict[str, Any]:
        return {
            "artifacts": [
                {
                    "kind": "result",
                    "name": "best_result.json",
                    "relative_key": f"experiments/{experiment_id}/runs/best_result.json",
                    "sha256": "0" * 64,
                    "epoch": 1 if self.alive else 2,
                }
            ],
        }


class ResultsStub:
    def __init__(self, fail_result: bool = False) -> None:
        self.results: list[dict[str, int]] = []
        self.fail_result = fail_result

    def ingest_external_result(self, experiment_id: str, result: dict[str, int]) -> None:
        if self.fail_result:
            raise RuntimeError("result import failed")
        self.results.append({"epoch": result["epoch"]})


class ArtifactsStub:
    def register_execution_artifact(self, experiment_id: str, artifact: dict[str, Any]) -> None:
        return None

    def register_run_checkpoint(self, identity: str) -> None:
        return None


def running_executor(*, fail_result: bool = False) -> tuple[TrainingJobExecutor, JobRecord]:
    executor = TrainingJobExecutor(
        TrainingStub(),
        ResultsStub(fail_result),
        ArtifactsStub(),
        object(),  # observation does not consult the store
    )
    job = JobRecord(
        id="experiment-1",
        kind="train",
        state="running",
        request=ResourceRequest(kind="train", requested_device="auto"),
        revision=3,
        claim_token="claim-1",
        assigned_device="cuda:0",
        payload={"intent_id": "intent-1", "actual_device": None},
    )
    return executor, job


def test_scheduler_imports_mutable_result_only_after_process_exit() -> None:
    executor, job = running_executor()

    first = executor.observe(job, NodeResources())

    assert executor.results.results == []
    assert first.events == ()

    executor.training.alive = False
    second = executor.observe(job, NodeResources())

    assert executor.results.results == [{"epoch": 2}]
    assert [(event.kind, event.data) for event in second.events] == [
        ("finished", {"result": "succeeded", "exit_code": 0})
    ]


def test_output_collection_error_does_not_block_terminal_state_update() -> None:
    executor, job = running_executor(fail_result=True)
    executor.training.alive = False

    observation = executor.observe(job, NodeResources())

    assert [(event.kind, event.data) for event in observation.events] == [
        ("finished", {"result": "succeeded", "exit_code": 0})
    ]


def _gpu_resources() -> NodeResources:
    return NodeResources(
        gpus=(
            GpuResources(
                cuda_index=0,
                uuid="GPU-process-group",
                total_bytes=1024,
                free_bytes=512,
                used_bytes=512,
                utilization_percent=10.0,
                process_pids=(789,),
            ),
        )
    )


def test_a_child_in_the_job_process_group_is_gpu_evidence(monkeypatch) -> None:
    executor, job = running_executor()
    executor.training.receipt = {"pid": 123, "pgid": 456}
    monkeypatch.setattr(
        "batteryland.experiments.training.training_executor.belongs_to_process_group",
        lambda pid, pgid: (pid, pgid) == (789, 456),
    )

    observation = executor.observe(job, _gpu_resources())

    assert [(event.kind, event.data) for event in observation.events] == [
        (
            "device_observed",
            {"gpu_uuid": "GPU-process-group", "pid": 789, "pgid": 456},
        )
    ]


def test_an_unrelated_gpu_process_is_not_evidence(monkeypatch) -> None:
    executor, job = running_executor()
    executor.training.receipt = {"pid": 123, "pgid": 456}
    monkeypatch.setattr(
        "batteryland.experiments.training.training_executor.belongs_to_process_group",
        lambda pid, pgid: False,
    )

    observation = executor.observe(job, _gpu_resources())

    assert observation.events == ()

from typing import Any

from batteryland.experiments.scheduler.training_executor import TrainingJobExecutor
from batteryland.scheduler.contract import JobRecord, NodeResources, ResourceRequest


class TrainingStub:
    def __init__(self) -> None:
        self.alive = True

    def status(self, experiment_id: str) -> dict[str, Any]:
        return {
            "receipt": {"pid": 123},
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

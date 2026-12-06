"""Validate native DeepPlatform experiment inputs."""

from typing import Annotated, Any, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from pydantic import ConfigDict, Field

from batteryland.api.schemas import Envelope, RequestModel
from batteryland.container import Container
from batteryland.experiments.training.runs import TrainingRunService

router = APIRouter(prefix="/api/v1/training", tags=["training"])


class FederatedStrategyDescriptor(RequestModel):
    name: str
    description: str
    parameters: dict[str, Any]


class FederatedTaskSupport(RequestModel):
    runner: str
    strategies: list[FederatedStrategyDescriptor]


class TaskDescriptor(RequestModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)
    type: str
    kind: Literal["train", "finetune", "evaluate", "federated"]
    requires_checkpoint: bool
    evaluation_only: bool
    constructor_schema: dict[str, Any] = Field(alias="schema")
    federated: FederatedTaskSupport | None = None


class ValidationRequest(RequestModel):
    config_text: str
    split_id: str | None = None
    split_version: int | None = None
    federated_split_id: str | None = None
    checkpoint_id: UUID | None = None


class LimitationDetail(RequestModel):
    code: str
    message: str
    scope: str | None = None
    type: str | None = None


class ValidationResult(RequestModel):
    valid: bool
    config: dict[str, Any]
    split: dict[str, Any]
    split_text: str
    split_id: str | None
    split_version: int | None
    federated_split_id: str | None = None
    receipt: dict[str, Any]
    execution_supported: bool
    limitations: list[str]
    limitation_details: list[LimitationDetail] = Field(default_factory=list)
    checkpoint: dict[str, Any] | None = None


def training_service(request: Request) -> TrainingRunService:
    return cast(Container, request.app.state.container).training_runs


@router.get("/tasks", response_model=Envelope[list[TaskDescriptor]])
def tasks(
    service: Annotated[TrainingRunService, Depends(training_service)],
) -> dict[str, Any]:
    return {"data": service.tasks()}


@router.get("/config-schema", response_model=Envelope[dict[str, Any]])
def config_schema(
    service: Annotated[TrainingRunService, Depends(training_service)],
) -> dict[str, Any]:
    return {"data": service.config_schema()}


@router.post("/validation", response_model=Envelope[ValidationResult])
def validate(
    body: ValidationRequest, service: Annotated[TrainingRunService, Depends(training_service)]
) -> dict[str, Any]:
    return {
        "data": service.validate(
            body.config_text,
            body.split_id,
            body.split_version,
            str(body.checkpoint_id) if body.checkpoint_id else None,
            body.federated_split_id,
        )
    }

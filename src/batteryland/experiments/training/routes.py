"""Validate native DeepPlatform experiment inputs."""

from typing import Annotated, Any, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Request

from batteryland.api.schemas import Envelope, RequestModel
from batteryland.container import Container
from batteryland.experiments.training.runs import TrainingRunService

router = APIRouter(prefix="/api/v1/training", tags=["training"])


class ValidationRequest(RequestModel):
    config_text: str
    split_id: str
    split_version: int
    checkpoint_id: UUID | None = None


class ValidationResult(RequestModel):
    valid: bool
    config: dict[str, Any]
    split: dict[str, Any]
    split_text: str
    split_id: str
    split_version: int
    receipt: dict[str, Any]
    execution_supported: bool
    limitations: list[str]
    checkpoint: dict[str, Any] | None = None


def training_service(request: Request) -> TrainingRunService:
    return cast(Container, request.app.state.container).training_runs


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
        )
    }

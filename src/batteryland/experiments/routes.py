"""Public workflow for complete provider-validated experiment inputs."""

from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import Field

from batteryland.api.deps import get_container, get_validated_experiments
from batteryland.api.schemas import Envelope, FederatedRoomSettings, Page, RequestModel
from batteryland.experiments.federated_clients import FederatedClientService
from batteryland.experiments.schemas import (
    ExperimentStatus,
    ExperimentSummary,
    FederatedClient,
    FederatedRoom,
)
from batteryland.experiments.service import ValidatedExperimentService

router = APIRouter(prefix="/validated-experiments", tags=["validated experiments"])


class ValidatedExperimentWrite(RequestModel):
    name: str = Field(min_length=1, max_length=200)
    config_text: str = Field(min_length=1, max_length=1024 * 1024)
    split_text: str = Field(default="", max_length=8 * 1024 * 1024)
    split_id: str | None = Field(default=None, min_length=1)
    split_version: int | None = Field(default=None, ge=1)
    receipt: dict[str, Any]
    checkpoint_id: UUID | None = None


class ValidatedExperimentUpdate(ValidatedExperimentWrite):
    expected_revision: int = Field(ge=1)


class ValidatedExperiment(RequestModel):
    id: str
    name: str
    state: str
    revision: int
    version: int
    requested_device: str | None
    resolved_device: str | None
    actual_device: str | None
    actual_gpu_uuid: str | None
    experiment_id: str
    config_text: str
    split_text: str
    split_id: str | None
    split_version: int | None
    federated: FederatedRoomSettings | None
    config_sha256: str
    split_sha256: str
    config: dict[str, Any]
    split: dict[str, Any]
    split_counts: dict[str, int]
    receipt: dict[str, Any]
    provider_commit: str
    checkpoint_id: str | None
    created_at: str


@router.get("", response_model=Envelope[Page[ExperimentSummary]])
def list_experiments(
    workflow: Annotated[ValidatedExperimentService, Depends(get_validated_experiments)],
    q: str | None = None,
    state: str | None = None,
    model_type: str | None = None,
    task_type: str | None = None,
    federated: bool | None = None,
    requested_device: str | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    filters = {
        "q": q,
        "state": state,
        "model_type": model_type,
        "task_type": task_type,
        "federated": federated,
        "requested_device": requested_device,
        "created_from": created_from.astimezone(UTC).isoformat() if created_from else None,
        "created_to": created_to.astimezone(UTC).isoformat() if created_to else None,
    }
    return {"data": workflow.list(filters, page, page_size)}


@router.post("", status_code=201, response_model=Envelope[ValidatedExperiment])
def create(
    body: ValidatedExperimentWrite,
    workflow: Annotated[ValidatedExperimentService, Depends(get_validated_experiments)],
) -> dict[str, Any]:
    return {
        "data": workflow.create(
            body.name,
            body.config_text,
            body.split_text,
            body.split_id,
            body.split_version,
            body.receipt,
            str(body.checkpoint_id) if body.checkpoint_id else None,
        )
    }


@router.get("/{experiment_id}", response_model=Envelope[ValidatedExperiment])
def get(
    experiment_id: UUID,
    workflow: Annotated[ValidatedExperimentService, Depends(get_validated_experiments)],
    version: int | None = Query(None, ge=1),
) -> dict[str, Any]:
    return {"data": workflow.get(str(experiment_id), version)}


@router.get("/{experiment_id}/status", response_model=Envelope[ExperimentStatus])
def status(
    experiment_id: UUID,
    workflow: Annotated[ValidatedExperimentService, Depends(get_validated_experiments)],
) -> dict[str, Any]:
    return {"data": workflow.status(str(experiment_id))}


class FederatedClientJoin(RequestModel):
    name: str
    split_id: str = Field(min_length=1)
    split_version: int = Field(ge=1)


def get_federated_clients(request: Request) -> FederatedClientService:
    container = get_container(request)
    return FederatedClientService(
        experiments=container.validated_experiments,
        training_runs=container.training_runs,
        splits=container.splits,
        provider=container.provider,
        server=container.federated_server_process,
    )


@router.post(
    "/{experiment_id}/federated-clients",
    status_code=202,
    response_model=Envelope[FederatedClient],
)
def join_federated_client(
    experiment_id: UUID,
    body: FederatedClientJoin,
    clients: Annotated[FederatedClientService, Depends(get_federated_clients)],
) -> dict[str, Any]:
    return {"data": clients.join(str(experiment_id), body.name, body.split_id, body.split_version)}


@router.get(
    "/{experiment_id}/federated-clients",
    response_model=Envelope[FederatedRoom],
)
def list_federated_clients(
    experiment_id: UUID,
    clients: Annotated[FederatedClientService, Depends(get_federated_clients)],
) -> dict[str, Any]:
    return {"data": clients.status(str(experiment_id))}


@router.delete("/{experiment_id}", response_model=Envelope[dict[str, bool]])
def delete(
    experiment_id: UUID,
    workflow: Annotated[ValidatedExperimentService, Depends(get_validated_experiments)],
) -> dict[str, Any]:
    return {"data": workflow.delete(str(experiment_id))}


class SplitMember(RequestModel):
    partition: Literal["train", "val", "test"]
    ordinal: int
    file_name: str


@router.get("/{experiment_id}/members", response_model=Envelope[Page[SplitMember]])
def members(
    experiment_id: UUID,
    workflow: Annotated[ValidatedExperimentService, Depends(get_validated_experiments)],
    version: int | None = Query(None, ge=1),
    partition: Literal["train", "val", "test"] | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    return {"data": workflow.members(str(experiment_id), version, partition, page, page_size)}


@router.put("/{experiment_id}", response_model=Envelope[ValidatedExperiment])
def update(
    experiment_id: UUID,
    body: ValidatedExperimentUpdate,
    workflow: Annotated[ValidatedExperimentService, Depends(get_validated_experiments)],
) -> dict[str, Any]:
    return {
        "data": workflow.update(
            str(experiment_id),
            body.expected_revision,
            body.name,
            body.config_text,
            body.split_text,
            body.split_id,
            body.split_version,
            body.receipt,
            str(body.checkpoint_id) if body.checkpoint_id else None,
        )
    }


@router.post(
    "/{experiment_id}/submit", status_code=202, response_model=Envelope[ValidatedExperiment]
)
def submit(
    experiment_id: UUID,
    workflow: Annotated[ValidatedExperimentService, Depends(get_validated_experiments)],
) -> dict[str, Any]:
    return {"data": workflow.submit(str(experiment_id))}


@router.post("/{experiment_id}/stop", status_code=202, response_model=Envelope[ValidatedExperiment])
def stop(
    experiment_id: UUID,
    workflow: Annotated[ValidatedExperimentService, Depends(get_validated_experiments)],
) -> dict[str, Any]:
    return {"data": workflow.stop(str(experiment_id))}

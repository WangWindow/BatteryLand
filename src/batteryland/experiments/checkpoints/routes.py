"""Manage platform checkpoint bundles used by fine-tuning and evaluation."""

from typing import Annotated, Any, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Depends, File, Form, Query, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import ConfigDict, Field

from batteryland.api.schemas import Envelope, Page, RequestModel
from batteryland.common.errors import DomainError
from batteryland.container import Container
from batteryland.experiments.checkpoints.service import CheckpointService

router = APIRouter(prefix="/api/v1", tags=["checkpoints"])

ROLES = Literal["weights", "label_scaler", "life_class_scaler"]


class CheckpointFile(RequestModel):
    role: ROLES
    name: str
    sha256: str
    size: int


class CheckpointReference(RequestModel):
    id: str
    name: str
    state: str


class CheckpointComponent(RequestModel):
    id: str
    provider_commit: str
    scope: str
    type: str
    source_hash: str | None


class CheckpointModel(RequestModel):
    type: str | None
    params: dict[str, Any] | None


class CheckpointBundle(RequestModel):
    id: str
    name: str
    description: str
    origin: str
    source_experiment_id: str | None
    created_at: str
    component: CheckpointComponent | None
    model: CheckpointModel
    files: list[CheckpointFile]
    experiments: list[CheckpointReference]
    weights_sha256: str | None
    size: int | None


class CheckpointUpdate(RequestModel):
    model_config = ConfigDict(extra="forbid")
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None


def service(request: Request) -> CheckpointService:
    return cast(Container, request.app.state.container).checkpoints


@router.get("/checkpoints", response_model=Envelope[Page[CheckpointBundle]])
def list_checkpoints(
    checkpoints: Annotated[CheckpointService, Depends(service)],
    component_id: UUID | None = None,
    source_experiment_id: UUID | None = None,
    q: str | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    return {
        "data": checkpoints.list_bundles(
            {
                "component_id": str(component_id) if component_id else None,
                "source_experiment_id": (
                    str(source_experiment_id) if source_experiment_id else None
                ),
                "q": q,
            },
            page,
            page_size,
        )
    }


@router.get("/checkpoints/{checkpoint_id}", response_model=Envelope[CheckpointBundle])
def get_checkpoint(
    checkpoint_id: UUID, checkpoints: Annotated[CheckpointService, Depends(service)]
) -> dict[str, Any]:
    return {"data": checkpoints.get(str(checkpoint_id))}


@router.post("/checkpoints", status_code=201, response_model=Envelope[CheckpointBundle])
def upload_checkpoint(
    checkpoints: Annotated[CheckpointService, Depends(service)],
    component_id: Annotated[UUID, Form()],
    file: Annotated[UploadFile, File()],
    name: Annotated[str | None, Form()] = None,
    description: Annotated[str | None, Form()] = None,
    label_scaler: Annotated[UploadFile | None, File()] = None,
    life_class_scaler: Annotated[UploadFile | None, File()] = None,
    source_experiment_id: Annotated[UUID | None, Form()] = None,
) -> dict[str, Any]:
    scalers = {}
    if label_scaler is not None:
        scalers["label_scaler"] = (label_scaler.filename or "label_scaler", label_scaler.file)
    if life_class_scaler is not None:
        scalers["life_class_scaler"] = (
            life_class_scaler.filename or "life_class_scaler",
            life_class_scaler.file,
        )
    return {
        "data": checkpoints.upload(
            str(component_id),
            file.filename or "weights.safetensors",
            file.file,
            name=name,
            description=description,
            scalers=scalers,
            source_experiment_id=str(source_experiment_id) if source_experiment_id else None,
        )
    }


@router.patch("/checkpoints/{checkpoint_id}", response_model=Envelope[CheckpointBundle])
def update_checkpoint(
    checkpoint_id: UUID,
    body: CheckpointUpdate,
    checkpoints: Annotated[CheckpointService, Depends(service)],
) -> dict[str, Any]:
    fields = {key: value for key, value in body.model_dump().items() if value is not None}
    if not fields:
        raise DomainError("invalid_input", "Provide a name or description to update")
    return {"data": checkpoints.update(str(checkpoint_id), fields)}


@router.delete("/checkpoints/{checkpoint_id}", response_model=Envelope[dict[str, bool]])
def delete_checkpoint(
    checkpoint_id: UUID, checkpoints: Annotated[CheckpointService, Depends(service)]
) -> dict[str, Any]:
    return {"data": checkpoints.delete(str(checkpoint_id))}


@router.get(
    "/checkpoints/{checkpoint_id}/files/{role}",
    response_class=FileResponse,
    responses={
        200: {
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            }
        }
    },
)
def download_checkpoint_file(
    checkpoint_id: UUID,
    role: ROLES,
    checkpoints: Annotated[CheckpointService, Depends(service)],
) -> FileResponse:
    path, name = checkpoints.download(str(checkpoint_id), role)
    return FileResponse(path, filename=name)

from typing import Annotated, Any, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Request
from fastapi.responses import FileResponse, PlainTextResponse

from batteryland.api.schemas import Envelope, RequestModel
from batteryland.container import Container
from batteryland.experiments.artifacts.service import ArtifactService

router = APIRouter(prefix="/api/v1", tags=["components and artifacts"])


class Artifact(RequestModel):
    id: str
    experiment_id: str | None
    component_id: str | None
    origin: str
    kind: str
    name: str
    sha256: str | None
    size: int | None
    availability: str
    is_directory: bool
    created_at: str
    # Display location relative to the owning experiment, e.g. runs/<run>/checkpoint/model.safetensors.
    path: str | None = None


def service(request: Request) -> ArtifactService:
    return cast(Container, request.app.state.container).artifacts


@router.get("/experiments/{experiment_id}/artifacts", response_model=Envelope[list[Artifact]])
def experiment_artifacts(
    experiment_id: UUID, artifacts: Annotated[ArtifactService, Depends(service)]
) -> dict[str, Any]:
    return {"data": artifacts.for_experiment(str(experiment_id))}


@router.get(
    "/artifacts/{artifact_id}/download",
    response_class=FileResponse,
    responses={
        200: {
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            }
        }
    },
)
def download(
    artifact_id: UUID, artifacts: Annotated[ArtifactService, Depends(service)]
) -> FileResponse:
    path, name = artifacts.download(str(artifact_id))
    return FileResponse(path, filename=name)


@router.get("/artifacts/{artifact_id}/preview/text", response_class=PlainTextResponse)
def preview_text(
    artifact_id: UUID, artifacts: Annotated[ArtifactService, Depends(service)]
) -> PlainTextResponse:
    _, text = artifacts.text_preview(str(artifact_id))
    return PlainTextResponse(
        text,
        headers={
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )

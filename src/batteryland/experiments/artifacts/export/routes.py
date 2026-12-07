"""HTTP export of completed experiment models."""

from typing import Annotated, Literal, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask

from batteryland.container import Container
from batteryland.experiments.artifacts.export.service import ModelExportService

router = APIRouter(prefix="/api/v1", tags=["exports"])


def service(request: Request) -> ModelExportService:
    return cast(Container, request.app.state.container).model_exports


@router.get(
    "/experiments/{experiment_id}/export",
    response_class=FileResponse,
    responses={
        200: {"content": {"application/zip": {"schema": {"type": "string", "format": "binary"}}}}
    },
)
def export_model(
    experiment_id: UUID,
    exports: Annotated[ModelExportService, Depends(service)],
    precision: Annotated[Literal["fp32", "fp16", "int8"], Query()] = "fp32",
) -> FileResponse:
    path, name = exports.export(str(experiment_id), precision)
    # The eviction policy must not delete this file while it is streaming.
    exports.lease(path)
    try:
        return FileResponse(
            path,
            filename=name,
            media_type="application/zip",
            headers={"Cache-Control": "private, no-store"},
            background=BackgroundTask(exports.release, path),
        )
    except BaseException:
        exports.release(path)
        raise

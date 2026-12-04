"""Resolve a source/battery selection without saving it as a dataset."""

from typing import Annotated, Any, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import Field

from batteryland.api.schemas import Envelope, Page, RequestModel
from batteryland.container import Container
from batteryland.datasets.assets.routes import Battery
from batteryland.datasets.catalog.logical import LogicalDatasetService

router = APIRouter(prefix="/api/v1/selections", tags=["selections"])


class SourceSelection(RequestModel):
    source_id: UUID
    expected_revision: int = Field(ge=1)
    include_all: bool = False
    battery_ids: list[UUID] = Field(default_factory=list)
    excluded_battery_ids: list[UUID] = Field(default_factory=list)


class PreviewWrite(RequestModel):
    source_selections: list[SourceSelection] = Field(min_length=1)


def service(request: Request) -> LogicalDatasetService:
    return cast(Container, request.app.state.container).logical_datasets


@router.post("/preview", response_model=Envelope[Page[Battery]])
def preview(
    body: PreviewWrite,
    selections: Annotated[LogicalDatasetService, Depends(service)],
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=40, ge=1, le=200),
) -> dict[str, Any]:
    return {
        "data": selections.preview(
            [item.model_dump(mode="json") for item in body.source_selections], page, page_size
        )
    }

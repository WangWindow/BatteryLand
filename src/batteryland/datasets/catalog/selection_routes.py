"""Resolve a source/battery selection without saving it as a dataset."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Query

from batteryland.api.deps import get_logical_datasets
from batteryland.api.schemas import Envelope, Page
from batteryland.datasets.assets.schemas import Battery
from batteryland.datasets.catalog.logical import LogicalDatasetService
from batteryland.datasets.catalog.schemas import PreviewWrite

router = APIRouter(prefix="/api/v1/selections", tags=["selections"])


@router.post("/preview", response_model=Envelope[Page[Battery]])
def preview(
    body: PreviewWrite,
    selections: Annotated[LogicalDatasetService, Depends(get_logical_datasets)],
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=40, ge=1, le=200),
) -> dict[str, Any]:
    return {
        "data": selections.preview(
            [item.model_dump(mode="json") for item in body.source_selections], page, page_size
        )
    }

"""Expose background asset-catalog synchronization state."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends

from batteryland.api.deps import get_catalog_status
from batteryland.api.schemas import Envelope, RequestModel
from batteryland.datasets.catalog.service import CatalogStatusService

router = APIRouter(prefix="/api/v1/catalog", tags=["catalog"])


class CatalogStatus(RequestModel):
    state: str
    generation: int
    file_count: int
    source_count: int
    started_at: str | None
    completed_at: str | None
    error: str | None


@router.get("/status", response_model=Envelope[CatalogStatus])
def get_status(
    catalog: Annotated[CatalogStatusService, Depends(get_catalog_status)],
) -> dict[str, Any]:
    return {"data": catalog.status()}

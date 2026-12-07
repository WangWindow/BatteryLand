from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from batteryland.api.deps import get_resources
from batteryland.api.schemas import Envelope, Page
from batteryland.datasets.assets.schemas import (
    Battery,
    BatteryFacets,
    DatasetRootInfo,
    DataSource,
    DiscoveredBatteryFile,
    Pagination,
    SourceOption,
)
from batteryland.datasets.assets.service import ResourceService

router = APIRouter(prefix="/api/v1", tags=["resources"])


@router.get("/data-sources", response_model=Envelope[Page[DataSource]])
def list_sources(
    paging: Annotated[Pagination, Query()],
    resources: Annotated[ResourceService, Depends(get_resources)],
) -> dict[str, Any]:
    return {"data": resources.list_sources(paging.page, paging.page_size)}


@router.get("/data-sources/options", response_model=Envelope[list[SourceOption]])
def source_options(
    resources: Annotated[ResourceService, Depends(get_resources)],
) -> dict[str, Any]:
    return {"data": resources.source_options()}


@router.get("/dataset-roots", response_model=Envelope[list[DatasetRootInfo]])
def dataset_roots(
    resources: Annotated[ResourceService, Depends(get_resources)],
) -> dict[str, Any]:
    return {"data": resources.dataset_roots()}


@router.get("/data-sources/{source_id}/files", response_model=Envelope[Page[DiscoveredBatteryFile]])
def source_files(
    source_id: UUID,
    resources: Annotated[ResourceService, Depends(get_resources)],
    q: str | None = Query(default=None, max_length=200),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
) -> dict[str, Any]:
    return {"data": resources.list_source_files(str(source_id), q, page, page_size)}


@router.get("/batteries", response_model=Envelope[Page[Battery]])
def list_batteries(
    resources: Annotated[ResourceService, Depends(get_resources)],
    source_ids: Annotated[list[UUID] | None, Query()] = None,
    q: str | None = None,
    chemistry: str | None = None,
    material: str | None = None,
    temperature_c: float | None = None,
    nominal_capacity_ah: float | None = None,
    temperature_c_min: float | None = None,
    temperature_c_max: float | None = None,
    nominal_capacity_ah_min: float | None = None,
    nominal_capacity_ah_max: float | None = None,
    availability: str | None = Query(default=None, max_length=32),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=50, ge=1, le=200),
) -> dict[str, Any]:
    filters = {
        "source_ids": [str(source_id) for source_id in source_ids]
        if source_ids is not None
        else None,
        "q": q,
        "chemistry": chemistry,
        "material": material,
        "temperature_c": temperature_c,
        "nominal_capacity_ah": nominal_capacity_ah,
        "temperature_c_min": temperature_c_min,
        "temperature_c_max": temperature_c_max,
        "nominal_capacity_ah_min": nominal_capacity_ah_min,
        "nominal_capacity_ah_max": nominal_capacity_ah_max,
        "availability": availability,
    }
    return {"data": resources.list_batteries(filters, page, page_size)}


@router.get("/batteries/facets", response_model=Envelope[BatteryFacets])
def battery_facets(
    resources: Annotated[ResourceService, Depends(get_resources)],
    source_ids: Annotated[list[UUID] | None, Query()] = None,
) -> dict[str, Any]:
    return {
        "data": resources.battery_facets(
            [str(source_id) for source_id in source_ids] if source_ids is not None else None
        )
    }


@router.get("/batteries/{battery_id}", response_model=Envelope[Battery])
def get_battery(
    battery_id: UUID, resources: Annotated[ResourceService, Depends(get_resources)]
) -> dict[str, Any]:
    return {"data": resources.get_battery(str(battery_id))}

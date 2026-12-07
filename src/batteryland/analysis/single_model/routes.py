"""HTTP routes for single-model SOH curve visualization."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from pydantic import Field

from batteryland.api.deps import get_single_model
from batteryland.api.schemas import Envelope, RequestModel

from .schemas import SohCurvesResult
from .service import SingleModelService

router = APIRouter(prefix="/api/v1/single-model", tags=["single-model"])


class SohCurveRequest(RequestModel):
    dataset_name: str = Field(min_length=1, max_length=200)
    file_names: list[str] = Field(min_length=1, max_length=200)
    max_points: int = Field(default=300, ge=50, le=1000)


@router.post("/soh-curves", response_model=Envelope[SohCurvesResult])
def soh_curves(
    body: SohCurveRequest, single_model: Annotated[SingleModelService, Depends(get_single_model)]
) -> dict[str, Any]:
    return {"data": single_model.soh_curves(body.dataset_name, body.file_names, body.max_points)}

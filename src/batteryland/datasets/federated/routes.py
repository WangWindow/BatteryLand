"""HTTP routes for federated client partitions."""

from typing import Annotated, Any, Self
from uuid import UUID

from fastapi import APIRouter, Depends, Query
from pydantic import Field, model_validator

from batteryland.api.deps import get_federated_splits
from batteryland.api.schemas import Envelope, Page, RequestModel
from batteryland.datasets.assets.schemas import Battery
from batteryland.datasets.federated.schemas import (
    METHODS,
    FederatedSplit,
    FederatedSplitPreview,
)
from batteryland.datasets.federated.service import FederatedSplitService

router = APIRouter(prefix="/federated-splits", tags=["federated-splits"])


class FederatedSplitGenerate(RequestModel):
    """The generation parameters, shared by preview and create.

    A preview is tried before the split is named, so ``name`` is optional here
    and ignored; the create model makes it required.
    """

    name: str = Field(default="", max_length=200)
    base_split_id: UUID
    base_split_version: int = Field(ge=1)
    method: METHODS
    client_count: int | None = Field(default=None, ge=2, le=10_000)
    ratio: float | None = Field(default=None, ge=0, le=1)
    alpha: float | None = Field(default=None, gt=0)
    seed: int | None = Field(default=None, ge=0, lt=2**32)

    @model_validator(mode="after")
    def method_parameters(self) -> Self:
        if self.method in {"random", "dirichlet"} and self.client_count is None:
            raise ValueError("随机等分和 Dirichlet 分布需要填写客户端数量")
        if self.method == "by_dataset_ratio":
            if self.ratio is None:
                raise ValueError("按数据集加比例需要填写保留比例")
            if self.alpha is not None:
                raise ValueError("按数据集加比例不使用 Alpha")
        elif self.method == "dirichlet":
            if self.alpha is None:
                raise ValueError("Dirichlet 分布需要填写 Alpha")
            if self.ratio is not None:
                raise ValueError("Dirichlet 分布不使用保留比例")
        elif self.ratio is not None or self.alpha is not None:
            raise ValueError("该生成方式不使用保留比例或 Alpha")
        return self


class FederatedSplitWrite(FederatedSplitGenerate):
    name: str = Field(min_length=1, max_length=200)


@router.get("", response_model=Envelope[Page[FederatedSplit]])
def list_federated_splits(
    federated: Annotated[FederatedSplitService, Depends(get_federated_splits)],
    q: str | None = Query(None, max_length=200),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    return {"data": federated.list(q, page, page_size)}


@router.post("", status_code=201, response_model=Envelope[FederatedSplit])
def create_federated_split(
    body: FederatedSplitWrite,
    federated: Annotated[FederatedSplitService, Depends(get_federated_splits)],
) -> dict[str, Any]:
    return {"data": federated.create(body.model_dump(mode="json", exclude_none=True))}


@router.post("/preview", response_model=Envelope[FederatedSplitPreview])
def preview_federated_split(
    body: FederatedSplitGenerate,
    federated: Annotated[FederatedSplitService, Depends(get_federated_splits)],
) -> dict[str, Any]:
    return {"data": federated.preview(body.model_dump(mode="json", exclude_none=True))}


@router.get("/{split_id}", response_model=Envelope[FederatedSplit])
def get_federated_split(
    split_id: UUID,
    federated: Annotated[FederatedSplitService, Depends(get_federated_splits)],
) -> dict[str, Any]:
    return {"data": federated.get(str(split_id))}


@router.get("/{split_id}/members", response_model=Envelope[Page[Battery]])
def federated_client_members(
    split_id: UUID,
    federated: Annotated[FederatedSplitService, Depends(get_federated_splits)],
    client: str = Query(min_length=1, max_length=200),
    q: str | None = Query(None, max_length=200),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    return {"data": federated.members(str(split_id), client, q, page, page_size)}


@router.delete("/{split_id}", response_model=Envelope[dict[str, bool]])
def delete_federated_split(
    split_id: UUID,
    federated: Annotated[FederatedSplitService, Depends(get_federated_splits)],
) -> dict[str, Any]:
    return {"data": federated.delete(str(split_id))}

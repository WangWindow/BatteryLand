"""HTTP routes for federated client partitions."""

from typing import Annotated, Any, Literal, Self, cast
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from pydantic import Field, model_validator

from batteryland.api.schemas import Envelope, Page, RequestModel
from batteryland.container import Container
from batteryland.datasets.assets.routes import Battery
from batteryland.datasets.federated.service import FederatedSplitService

router = APIRouter(prefix="/api/v1/federated-splits", tags=["federated-splits"])

METHODS = Literal["random", "by_dataset", "by_dataset_ratio", "dirichlet"]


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
            raise ValueError("This method requires a client count")
        if self.method == "by_dataset_ratio":
            if self.ratio is None:
                raise ValueError("The by-dataset ratio method requires a ratio")
            if self.alpha is not None:
                raise ValueError("The by-dataset ratio method does not use alpha")
        elif self.method == "dirichlet":
            if self.alpha is None:
                raise ValueError("The Dirichlet method requires alpha")
            if self.ratio is not None:
                raise ValueError("The Dirichlet method does not use a ratio")
        elif self.ratio is not None or self.alpha is not None:
            raise ValueError("This method does not use a ratio or alpha")
        return self


class FederatedSplitWrite(FederatedSplitGenerate):
    name: str = Field(min_length=1, max_length=200)


class FederatedClient(RequestModel):
    name: str
    files: list[str]


class FederatedPayload(RequestModel):
    dataset: str
    clients: list[FederatedClient]
    val: list[str]
    test: list[str]


class FederatedSplitCounts(RequestModel):
    clients: int = Field(ge=0)
    members: int = Field(ge=0)
    val: int = Field(ge=0)
    test: int = Field(ge=0)


class FederatedSplit(RequestModel):
    id: str
    name: str
    dataset: str
    base_split_id: str | None
    base_split_version: int | None
    content_hash: str
    method: METHODS
    seed: int
    client_count: int
    ratio: float | None
    alpha: float | None
    revision: int
    counts: FederatedSplitCounts
    payload: FederatedPayload | None = None
    created_at: str
    updated_at: str


class LifeLabelRange(RequestModel):
    minimum: float | None
    median: float | None
    maximum: float | None


class FederatedPreviewClient(RequestModel):
    name: str
    member_count: int = Field(ge=0)
    labelled_count: int = Field(ge=0)
    labels: LifeLabelRange


class FederatedSplitPreview(RequestModel):
    dataset: str
    method: METHODS
    seed: int
    client_count: int
    ratio: float | None
    alpha: float | None
    clients: list[FederatedPreviewClient]
    val_count: int
    test_count: int


def service(request: Request) -> FederatedSplitService:
    return cast(Container, request.app.state.container).federated_splits


@router.get("", response_model=Envelope[Page[FederatedSplit]])
def list_federated_splits(
    federated: Annotated[FederatedSplitService, Depends(service)],
    q: str | None = Query(None, max_length=200),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    return {"data": federated.list(q, page, page_size)}


@router.post("", status_code=201, response_model=Envelope[FederatedSplit])
def create_federated_split(
    body: FederatedSplitWrite,
    federated: Annotated[FederatedSplitService, Depends(service)],
) -> dict[str, Any]:
    return {"data": federated.create(body.model_dump(mode="json", exclude_none=True))}


@router.post("/preview", response_model=Envelope[FederatedSplitPreview])
def preview_federated_split(
    body: FederatedSplitGenerate,
    federated: Annotated[FederatedSplitService, Depends(service)],
) -> dict[str, Any]:
    return {"data": federated.preview(body.model_dump(mode="json", exclude_none=True))}


@router.get("/{split_id}", response_model=Envelope[FederatedSplit])
def get_federated_split(
    split_id: UUID,
    federated: Annotated[FederatedSplitService, Depends(service)],
) -> dict[str, Any]:
    return {"data": federated.get(str(split_id))}


@router.get("/{split_id}/members", response_model=Envelope[Page[Battery]])
def federated_client_members(
    split_id: UUID,
    federated: Annotated[FederatedSplitService, Depends(service)],
    client: str = Query(min_length=1, max_length=200),
    q: str | None = Query(None, max_length=200),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    return {"data": federated.members(str(split_id), client, q, page, page_size)}


@router.delete("/{split_id}", response_model=Envelope[dict[str, bool]])
def delete_federated_split(
    split_id: UUID,
    federated: Annotated[FederatedSplitService, Depends(service)],
) -> dict[str, Any]:
    return {"data": federated.delete(str(split_id))}

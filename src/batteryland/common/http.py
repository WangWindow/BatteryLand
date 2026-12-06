"""Transport helpers shared by API modules that must not import the API package."""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict


class RequestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Envelope[T](BaseModel):
    code: Literal[0] = 0
    message: str = "ok"
    data: T


class Page[T](BaseModel):
    items: list[T]
    total: int
    page: int
    page_size: int


class ExperimentSummary(RequestModel):
    id: str
    name: str
    kind: str
    state: str
    revision: int
    created_at: str
    federated_split_id: str | None = None
    requested_device: str | None
    effective_device: str | None
    actual_device: str | None
    actual_gpu_uuid: str | None
    execution: dict[str, Any] | None
    collection: dict[str, Any]

"""Shared typed HTTP envelope and request defaults."""

from typing import Any

from pydantic import BaseModel, Field

from batteryland.common.http import Envelope, Page, RequestModel

__all__ = [
    "Envelope",
    "ErrorData",
    "ErrorEnvelope",
    "ErrorField",
    "FederatedRoomSettings",
    "FederatedRoomStrategy",
    "Page",
    "RequestModel",
    "SchedulerGpuResources",
    "SchedulerNode",
    "SchedulerNodeResources",
]


class FederatedRoomStrategy(RequestModel):
    name: str
    parameters: dict[str, Any]


class FederatedRoomSettings(RequestModel):
    """The server room settings one federated experiment declares."""

    expected_clients: int
    rounds: int
    local_epochs: int
    strategy: FederatedRoomStrategy


class ErrorField(BaseModel):
    path: str
    message: str


class ErrorData(BaseModel):
    error: str
    fields: list[ErrorField] = Field(default_factory=list)
    details: dict[str, Any] = Field(default_factory=dict)


class ErrorEnvelope(BaseModel):
    code: int
    message: str
    data: ErrorData


class SchedulerGpuResources(RequestModel):
    cuda_index: int
    uuid: str | None
    total_bytes: int
    free_bytes: int
    memory_used_bytes: int | None
    utilization_percent: float | None
    process_pids: list[int] | None
    slots_total: int
    slots_used: int
    reason: str | None


class SchedulerNodeResources(RequestModel):
    cpu_percent: float | None
    memory_total: int
    memory_available: int
    gpus: list[SchedulerGpuResources]
    reason: str | None


class SchedulerNode(RequestModel):
    id: str
    last_seen_at: str
    resources: SchedulerNodeResources

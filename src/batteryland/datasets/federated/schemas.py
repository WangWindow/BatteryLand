"""Response models for stored and computed federated partitions.

The preview response and the computed validation summary are the same shape:
what the platform would generate for one base split and one settings object.
"""

from typing import Literal

from pydantic import Field

from batteryland.api.schemas import RequestModel

METHODS = Literal["random", "by_dataset", "by_dataset_ratio", "dirichlet"]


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
    """One computed partition: preview response and validation summary."""

    dataset: str
    method: METHODS
    seed: int
    client_count: int
    ratio: float | None
    alpha: float | None
    clients: list[FederatedPreviewClient]
    val_count: int
    test_count: int
    base_split_id: str
    base_split_version: int
    content_hash: str
    settings_sha256: str

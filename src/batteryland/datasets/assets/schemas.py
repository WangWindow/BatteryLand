"""Request and response models shared by the data-source and battery routes."""

from typing import Any

from pydantic import Field

from batteryland.api.schemas import RequestModel


class SourceOption(RequestModel):
    root_alias: str
    display_name: str
    availability: str
    file_count: int


class DataSource(RequestModel):
    id: str
    name: str
    root_alias: str
    group_prefix: str
    revision: int
    battery_count: int
    available_battery_count: int
    dataset_count: int = 0
    availability: str
    created_at: str


class DescriptorIssueInfo(RequestModel):
    code: str
    message: str
    path: str


class DescriptorDatasetInfo(RequestModel):
    name: str
    description: str | None = None
    category: Any = None


class RootDescriptorInfo(RequestModel):
    present: bool
    schema_version: int | None = None
    name: str | None = None
    description: str | None = None
    owner: str | None = None
    version: str | None = None
    datasets: list[DescriptorDatasetInfo]
    issues: list[DescriptorIssueInfo]


class DatasetRootInfo(RequestModel):
    root_alias: str
    path: str
    availability: str
    descriptor: RootDescriptorInfo


class Battery(RequestModel):
    id: str
    source_id: str
    file_name: str
    relative_key: str
    parent_battery_id: str | None
    metadata: dict[str, Any]
    availability: str
    file_size_bytes: int | None
    modified_at_ns: int | None
    created_at: str


class DiscoveredBatteryFile(RequestModel):
    file_name: str
    relative_key: str
    size_bytes: int = Field(ge=0)
    importable: bool
    reason: str | None


class BatteryFacetRange(RequestModel):
    min: float
    max: float


class BatteryFacets(RequestModel):
    # Attribute names are open-ended in the battery metadata.
    values: dict[str, list[str]]
    ranges: dict[str, BatteryFacetRange]


class Pagination(RequestModel):
    page: int = Field(default=1, ge=1)
    page_size: int = Field(default=50, ge=1, le=200)

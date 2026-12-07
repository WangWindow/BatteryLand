"""Source selections shared by the selection and logical-dataset routes."""

from uuid import UUID

from pydantic import Field

from batteryland.api.schemas import RequestModel


class SourceSelection(RequestModel):
    source_id: UUID
    expected_revision: int = Field(ge=1)
    include_all: bool = False
    battery_ids: list[UUID] = Field(default_factory=list)
    excluded_battery_ids: list[UUID] = Field(default_factory=list)


class PreviewWrite(RequestModel):
    source_selections: list[SourceSelection] = Field(min_length=1)

"""Shared typed HTTP envelope and request defaults."""

from typing import Any

from pydantic import BaseModel, Field

from batteryland.common.http import Envelope, Page, RequestModel

__all__ = [
    "Envelope",
    "ErrorData",
    "ErrorEnvelope",
    "ErrorField",
    "Page",
    "RequestModel",
]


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

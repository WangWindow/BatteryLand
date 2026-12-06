"""Read-only HTTP edge for the append-only operation log."""

from __future__ import annotations

from typing import Annotated, Any, cast

from fastapi import APIRouter, Depends, Query, Request

from batteryland.api.schemas import Envelope, Page, RequestModel
from batteryland.audit.service import OperationLogService
from batteryland.container import Container

router = APIRouter(prefix="/api/v1/operation-logs", tags=["operation-logs"])


class OperationLogEntry(RequestModel):
    id: str
    created_at: str
    category: str
    action: str
    target_kind: str
    target_id: str | None
    target_name: str | None
    summary: str
    detail: dict[str, Any]
    actor: str | None


class OperationCategory(RequestModel):
    value: str
    label: str


class OperationLogMeta(RequestModel):
    categories: list[OperationCategory]


def service(request: Request) -> OperationLogService:
    return cast(Container, request.app.state.container).operation_logs


@router.get("", response_model=Envelope[Page[OperationLogEntry]])
def list_operation_logs(
    operations: Annotated[OperationLogService, Depends(service)],
    q: str | None = Query(None, max_length=200),
    category: str | None = Query(None, max_length=100),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    return {"data": operations.list(q=q, category=category, page=page, page_size=page_size)}


@router.get("/meta", response_model=Envelope[OperationLogMeta])
def operation_log_meta(
    operations: Annotated[OperationLogService, Depends(service)],
) -> dict[str, Any]:
    return {"data": operations.meta()}

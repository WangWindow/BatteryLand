"""HTTP edge for recorded battery index and domain-shift analyses."""

from __future__ import annotations

from typing import Annotated, Any, Literal, cast

from fastapi import APIRouter, Depends, Query, Request

from batteryland.api.schemas import Envelope, Page, RequestModel
from batteryland.container import Container

from .service import AnalysisRunService

router = APIRouter(prefix="/api/v1/analysis-runs", tags=["analysis-runs"])


class AnalysisRun(RequestModel):
    id: str
    kind: Literal["battery_index", "domain_shift"]
    title: str
    state: Literal["queued", "running", "paused", "succeeded", "failed", "cancelled"]
    progress_done: int
    progress_total: int
    progress_unit: str | None
    params: dict[str, Any]
    summary: str | None
    error: str | None
    scheduler_job_id: str | None
    created_at: str
    started_at: str | None
    finished_at: str | None
    archived_at: str | None


class AnalysisRunDetail(AnalysisRun):
    result: dict[str, Any] | None


class AnalysisRunOption(RequestModel):
    value: str
    label: str


class AnalysisRunMeta(RequestModel):
    kinds: list[AnalysisRunOption]
    states: list[AnalysisRunOption]


class AnalysisRunArchive(RequestModel):
    id: str
    archived_at: str


def service(request: Request) -> AnalysisRunService:
    return cast(Container, request.app.state.container).analysis_runs


@router.get("", response_model=Envelope[Page[AnalysisRun]])
def list_analysis_runs(
    runs: Annotated[AnalysisRunService, Depends(service)],
    q: str | None = Query(None, max_length=200),
    kind: Literal["battery_index", "domain_shift"] | None = None,
    state: Literal["queued", "running", "paused", "succeeded", "failed", "cancelled"] | None = None,
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    return {"data": runs.list_runs(q=q, kind=kind, state=state, page=page, page_size=page_size)}


@router.get("/meta", response_model=Envelope[AnalysisRunMeta])
def analysis_run_meta(
    runs: Annotated[AnalysisRunService, Depends(service)],
) -> dict[str, Any]:
    return {"data": runs.meta()}


@router.get("/{run_id}", response_model=Envelope[AnalysisRunDetail])
def analysis_run_detail(
    run_id: str, runs: Annotated[AnalysisRunService, Depends(service)]
) -> dict[str, Any]:
    return {"data": runs.detail(run_id)}


@router.post("/{run_id}/rerun", response_model=Envelope[AnalysisRunDetail])
def rerun_analysis(
    run_id: str, runs: Annotated[AnalysisRunService, Depends(service)]
) -> dict[str, Any]:
    return {"data": runs.rerun(run_id)}


@router.delete("/{run_id}", response_model=Envelope[AnalysisRunArchive])
def archive_analysis(
    run_id: str, runs: Annotated[AnalysisRunService, Depends(service)]
) -> dict[str, Any]:
    return {"data": runs.archive(run_id)}

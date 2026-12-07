import asyncio
import json
from collections.abc import AsyncIterator
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, Query, Request
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from batteryland.api.deps import get_results
from batteryland.api.schemas import Envelope, Page
from batteryland.common.errors import DomainError
from batteryland.experiments.results.schemas import LogChunk, Metric, Result
from batteryland.experiments.results.service import ResultService

router = APIRouter(prefix="/api/v1/experiments", tags=["results and logs"])


@router.get("/{experiment_id}/results", response_model=Envelope[Result])
def result(
    experiment_id: UUID, results: Annotated[ResultService, Depends(get_results)]
) -> dict[str, Any]:
    return {"data": results.get(str(experiment_id))}


@router.get("/{experiment_id}/metrics", response_model=Envelope[Page[Metric]])
def metrics(
    experiment_id: UUID,
    results: Annotated[ResultService, Depends(get_results)],
    stage: str | None = None,
    name: str | None = None,
    after_epoch: int | None = Query(None, ge=0),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=200),
) -> dict[str, Any]:
    return {
        "data": results.metrics(
            str(experiment_id),
            {"stage": stage, "name": name, "after_epoch": after_epoch},
            page,
            page_size,
        )
    }


@router.get("/{experiment_id}/logs", response_model=Envelope[LogChunk])
def logs(
    experiment_id: UUID,
    results: Annotated[ResultService, Depends(get_results)],
    stream: Literal["train", "console"] = "train",
    cursor: str | None = None,
    limit_bytes: int = Query(65536, ge=1, le=65536),
) -> dict[str, Any]:
    return {"data": results.logs(str(experiment_id), stream, cursor, limit_bytes)}


@router.get(
    "/{experiment_id}/logs/stream",
    response_class=StreamingResponse,
    responses={200: {"content": {"text/event-stream": {"schema": {"type": "string"}}}}},
)
async def log_stream(
    experiment_id: UUID,
    request: Request,
    results: Annotated[ResultService, Depends(get_results)],
    stream: Literal["train", "console"] = "train",
    cursor: str | None = None,
    last_event_id: Annotated[str | None, Header()] = None,
) -> StreamingResponse:
    identity = str(experiment_id)
    # Validate before response headers are sent; later errors become SSE error events.
    if cursor and last_event_id and cursor != last_event_id:
        await run_in_threadpool(results.logs, identity, stream, cursor, 65536)
    first = await run_in_threadpool(results.logs, identity, stream, last_event_id or cursor, 65536)

    async def events() -> AsyncIterator[str]:
        chunk = first
        previous_state = None
        while True:
            if await request.is_disconnected():
                return
            if chunk["text"]:
                yield f"id: {chunk['next_cursor']}\nevent: log\ndata: {json.dumps(chunk)}\n\n"
            if chunk["state"] != previous_state:
                yield f"event: state\ndata: {json.dumps({'state': chunk['state']})}\n\n"
                previous_state = chunk["state"]
            if chunk["eof"]:
                yield f"event: end\ndata: {json.dumps(chunk)}\n\n"
                return
            await asyncio.sleep(0.2)
            try:
                chunk = await run_in_threadpool(
                    results.logs, identity, stream, chunk["next_cursor"], 65536
                )
            except DomainError as exc:
                yield f"event: error\ndata: {json.dumps({'error': exc.symbol, 'message': exc.message})}\n\n"
                return

    return StreamingResponse(
        events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"}
    )

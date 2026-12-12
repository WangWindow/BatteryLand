import asyncio
import logging
from collections.abc import AsyncGenerator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from batteryland.api.compression import NegotiatedGZipMiddleware
from batteryland.api.routers import register_routers
from batteryland.api.schemas import ErrorData, ErrorEnvelope, ErrorField
from batteryland.api.service_routes import register_service_routes, ui_fallback
from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.container import Container
from batteryland.logging_setup import FailureReporter, log_startup_facts

ERRORS = {
    "invalid_input": (1001, 422),
    "not_found": (1002, 404),
    "conflict": (1003, 409),
    "resource_in_use": (1004, 409),
    "unsupported_device": (1005, 422),
    "unsupported_capability": (1006, 501),
    "provider_unavailable": (1007, 503),
    "integration_precondition_failed": (1008, 409),
    "cursor_invalid": (1009, 409),
    "storage_corrupt": (1010, 500),
    "storage_busy": (1011, 503),
    "no_ground_truth": (1012, 422),
    "needs_reconciliation": (1013, 409),
    "unauthorized": (1014, 401),
}


def lifespan(
    configuration: Settings,
    *,
    start_monitor: bool,
    first_party_root: Path | None = None,
) -> Callable[[FastAPI], AbstractAsyncContextManager[None, bool | None]]:
    """Build the startup and shutdown context manager for one configuration."""

    @asynccontextmanager
    async def run(app: FastAPI) -> AsyncGenerator[None]:
        logger = logging.getLogger(__name__)
        for problem in configuration.problems():
            logger.warning("Configuration problem: %s", problem)
        container = Container(configuration, first_party_root=first_party_root)
        app.state.container = container
        app.state.scheduler_core = container.scheduler
        app.state.scheduler = None
        log_startup_facts(configuration, container.database, container.provider)
        stopped = asyncio.Event()
        scheduler_failures = FailureReporter(logger, "Local scheduler tick")
        catalog_failures = FailureReporter(logger, "Asset catalog synchronization")

        async def schedule_local(scheduler: Any) -> None:
            while not stopped.is_set():
                try:
                    await run_in_threadpool(scheduler.tick)
                except Exception as exc:
                    scheduler_failures.failed(exc)
                else:
                    scheduler_failures.recovered()
                try:
                    await asyncio.wait_for(stopped.wait(), timeout=5)
                except TimeoutError:
                    pass

        async def synchronize_catalog() -> None:
            while not stopped.is_set():
                try:
                    await run_in_threadpool(container.catalog_indexer.index)
                except Exception as exc:
                    catalog_failures.failed(exc)
                else:
                    catalog_failures.recovered()
                try:
                    await asyncio.wait_for(
                        stopped.wait(), timeout=configuration.catalog_scan_interval_seconds
                    )
                except TimeoutError:
                    pass

        tasks: list[asyncio.Task[None]] = []
        try:
            # Recover persisted background jobs before the first scheduler tick.
            container.scheduler.sweep()
            if configuration.auto_index_catalog:
                tasks.append(asyncio.create_task(synchronize_catalog()))
            if start_monitor:
                app.state.scheduler = container.scheduler
                tasks.append(asyncio.create_task(schedule_local(container.scheduler)))
            yield
        finally:
            stopped.set()
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)
            container.close()

    return run


def create_app(
    settings: Settings | None = None,
    *,
    start_monitor: bool = False,
    first_party_root: Path | None = None,
) -> FastAPI:
    """Build the API without importing or launching the training framework."""
    configuration = settings or Settings.from_env()
    app = FastAPI(
        title="BatteryLand Backend",
        version="1.0.0",
        lifespan=lifespan(
            configuration,
            start_monitor=start_monitor,
            first_party_root=first_party_root,
        ),
        responses={status: {"model": ErrorEnvelope} for _, status in ERRORS.values()},
    )
    app.add_middleware(NegotiatedGZipMiddleware, minimum_size=500, compresslevel=4)
    app.state.settings = configuration
    register_routers(app)
    register_service_routes(app)

    @app.exception_handler(DomainError)
    async def business_error(request: Request, exc: DomainError) -> JSONResponse:
        code, status = ERRORS.get(exc.symbol, (1010, 500))
        body = ErrorEnvelope(
            code=code,
            message=exc.message,
            data=ErrorData(error=exc.symbol, details=exc.details),
        )
        return JSONResponse(status_code=status, content=body.model_dump(mode="json"))

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        fields = [
            ErrorField(path=".".join(str(part) for part in item["loc"]), message=item["msg"])
            for item in exc.errors()
        ]
        body = ErrorEnvelope(
            code=1001,
            message="Request validation failed",
            data=ErrorData(error="invalid_input", fields=fields),
        )
        return JSONResponse(status_code=422, content=body.model_dump(mode="json"))

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException) -> Response:
        if exc.status_code == 404 and request.method == "GET":
            fallback = ui_fallback(configuration.ui_dist, request)
            if fallback is not None:
                return fallback
        symbol = "not_found" if exc.status_code == 404 else "invalid_input"
        body = ErrorEnvelope(
            code=ERRORS[symbol][0], message=str(exc.detail), data=ErrorData(error=symbol)
        )
        return JSONResponse(
            status_code=exc.status_code, content=body.model_dump(mode="json"), headers=exc.headers
        )

    @app.exception_handler(Exception)
    async def internal_error(request: Request, exc: Exception) -> JSONResponse:
        logging.getLogger(__name__).error("Unhandled backend failure", exc_info=exc)
        body = ErrorEnvelope(
            code=1010, message="Backend operation failed", data=ErrorData(error="storage_corrupt")
        )
        return JSONResponse(status_code=500, content=body.model_dump(mode="json"))

    return app

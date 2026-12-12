import asyncio
import logging
from collections.abc import AsyncGenerator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from batteryland.api.compression import NegotiatedGZipMiddleware
from batteryland.api.routers import register_routers
from batteryland.api.schemas import ErrorData, ErrorEnvelope, ErrorField
from batteryland.api.service_routes import register_service_routes, ui_fallback
from batteryland.app.config import Settings
from batteryland.app.container import Container
from batteryland.app.logging_setup import FailureReporter, log_startup_facts
from batteryland.common.errors import DomainError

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


async def run_periodically(
    stopped: asyncio.Event,
    operation: Callable[[], None],
    *,
    interval_seconds: float,
    failures: FailureReporter,
) -> None:
    """Run one operation immediately, then on an interval until shutdown."""
    while not stopped.is_set():
        try:
            await run_in_threadpool(operation)
        except Exception as exc:
            failures.failed(exc)
        else:
            failures.recovered()
        try:
            await asyncio.wait_for(stopped.wait(), timeout=interval_seconds)
        except TimeoutError:
            pass


def lifespan(
    configuration: Settings, *, start_monitor: bool
) -> Callable[[FastAPI], AbstractAsyncContextManager[None, bool | None]]:
    """Build the startup and shutdown context manager for one configuration."""

    @asynccontextmanager
    async def run(app: FastAPI) -> AsyncGenerator[None]:
        logger = logging.getLogger(__name__)
        for problem in configuration.problems():
            logger.warning("Configuration problem: %s", problem)
        container = Container(configuration)
        app.state.container = container
        app.state.scheduler = None
        log_startup_facts(configuration, container.database, container.provider)
        stopped = asyncio.Event()
        scheduler_failures = FailureReporter(logger, "Local scheduler tick")
        catalog_failures = FailureReporter(logger, "Asset catalog synchronization")

        tasks: list[asyncio.Task[None]] = []
        try:
            # Recover persisted background jobs before the first scheduler tick.
            container.scheduler.sweep()
            if configuration.auto_index_catalog:
                tasks.append(
                    asyncio.create_task(
                        run_periodically(
                            stopped,
                            container.catalog_indexer.index,
                            interval_seconds=configuration.catalog_scan_interval_seconds,
                            failures=catalog_failures,
                        )
                    )
                )
            if start_monitor:
                app.state.scheduler = container.scheduler
                tasks.append(
                    asyncio.create_task(
                        run_periodically(
                            stopped,
                            container.scheduler.tick,
                            interval_seconds=5,
                            failures=scheduler_failures,
                        )
                    )
                )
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
) -> FastAPI:
    """Build the API without importing or launching the training framework."""
    configuration = settings or Settings.from_env()
    app = FastAPI(
        title="BatteryLand Backend",
        version="1.0.0",
        lifespan=lifespan(configuration, start_monitor=start_monitor),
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

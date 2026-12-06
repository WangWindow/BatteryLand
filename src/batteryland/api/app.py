import asyncio
import logging
import mimetypes
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException

from batteryland.analysis.comparisons.routes import router as analysis_router
from batteryland.analysis.domain_shift.routes import router as domain_shift_router
from batteryland.analysis.single_model.routes import router as single_model_router
from batteryland.api.compression import (
    STATIC_GZIP,
    NegotiatedGZipMiddleware,
    accepts_gzip,
    is_compressible_path,
)
from batteryland.api.schemas import Envelope, ErrorData, ErrorEnvelope, ErrorField
from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.container import Container
from batteryland.datasets.analysis.audit_routes import router as battery_audit_router
from batteryland.datasets.analysis.routes import router as battery_analysis_router
from batteryland.datasets.assets.routes import router as resources_router
from batteryland.datasets.catalog.logical_routes import router as logical_datasets_router
from batteryland.datasets.catalog.selection_routes import router as selections_router
from batteryland.datasets.catalog.status_routes import router as catalog_status_router
from batteryland.datasets.splits.routes import router as splits_router
from batteryland.experiments.artifacts.export.routes import router as exports_router
from batteryland.experiments.artifacts.routes import router as artifacts_router
from batteryland.experiments.checkpoints.routes import router as checkpoints_router
from batteryland.experiments.components.routes import router as components_router
from batteryland.experiments.results.routes import router as results_router
from batteryland.experiments.scheduler.routes import jobs_router as scheduler_jobs_router
from batteryland.experiments.scheduler.routes import router as scheduler_router
from batteryland.experiments.scheduler.service import LocalScheduler
from batteryland.experiments.training.routes import router as training_router
from batteryland.experiments.validated_routes import router as validated_experiments_router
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

# Prefixes owned by the API. A request below one of these must never fall back to
# the single-page application, so an unknown route still answers the JSON error.
RESERVED_PREFIXES = frozenset({"api", "health", "docs", "openapi.json", "redoc"})
IMMUTABLE_CACHE = "public, max-age=31536000, immutable"
NO_CACHE = "no-cache"
UI_HINT = (
    "The BatteryLand UI has not been built. Run ./scripts/run.sh (it builds the UI "
    "when needed) or `bun run build` in src/batteryland_ui. Use "
    "./scripts/run.sh --dev for the Vite development server.\n"
)


def _inside(root: Path, candidate: Path) -> bool:
    """Whether ``candidate`` resolves to a path below ``root``."""
    try:
        candidate.resolve().relative_to(root.resolve())
    except ValueError:
        return False
    return True


def _file_response(
    path: Path,
    *,
    request: Request,
    cache_control: str,
) -> Response:
    """Serve a UI file, compressing compressible content once and reusing it."""
    if accepts_gzip(request.headers.get("accept-encoding")) and is_compressible_path(path):
        body = STATIC_GZIP.compressed(path)
        if body is not None:
            media_type, _ = mimetypes.guess_type(path.name)
            return Response(
                content=body,
                media_type=media_type,
                headers={
                    "Cache-Control": cache_control,
                    "Content-Encoding": "gzip",
                    "Vary": "Accept-Encoding",
                },
            )
    headers = {"Cache-Control": cache_control}
    if is_compressible_path(path):
        headers["Vary"] = "Accept-Encoding"
    return FileResponse(path, headers=headers)


def _ui_response(ui_dist: Path, request: Request, path: str) -> Response:
    """Serve the built UI, falling back to its entry page for client routes."""
    entry = ui_dist / "index.html"
    normalized = path.strip("/")
    if not entry.is_file():
        if not normalized:
            return PlainTextResponse(UI_HINT)
        return PlainTextResponse("Not Found", status_code=404)
    if normalized:
        candidate = ui_dist / normalized
        # Vite copies public/ files (for example the guide screenshots) to the
        # build root next to the hashed assets. Serve real files; client routes
        # do not exist on disk and get the entry page below.
        if _inside(ui_dist, candidate) and candidate.is_file():
            cache = IMMUTABLE_CACHE if normalized.startswith("assets/") else NO_CACHE
            return _file_response(candidate, request=request, cache_control=cache)
    return _file_response(entry, request=request, cache_control=NO_CACHE)


def create_app(
    settings: Settings | None = None,
    *,
    start_monitor: bool = False,
) -> FastAPI:
    """Build the API without importing or launching the training framework."""
    configuration = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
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

        async def schedule_local(scheduler: LocalScheduler) -> None:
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
            container.scheduler_state.sweep_jobs()
            if configuration.auto_index_catalog:
                tasks.append(asyncio.create_task(synchronize_catalog()))
            if start_monitor:
                scheduler = LocalScheduler(
                    container.scheduler_state,
                    container.validated_experiments,
                    container.training_runs,
                    container.results,
                    container.artifacts,
                    configuration.data_dir,
                    analysis=container.battery_analysis,
                    max_jobs_per_gpu=configuration.max_jobs_per_gpu,
                    min_free_bytes=configuration.min_free_gpu_bytes,
                )
                app.state.scheduler = scheduler
                tasks.append(asyncio.create_task(schedule_local(scheduler)))
            yield
        finally:
            stopped.set()
            if tasks:
                await asyncio.gather(*tasks, return_exceptions=True)
            container.close()

    app = FastAPI(
        title="BatteryLand Backend",
        version="1.0.0",
        lifespan=lifespan,
        responses={status: {"model": ErrorEnvelope} for _, status in ERRORS.values()},
    )
    app.add_middleware(NegotiatedGZipMiddleware, minimum_size=500, compresslevel=4)
    app.state.settings = configuration
    # Static battery analysis paths must match before /batteries/{battery_id}.
    app.include_router(battery_analysis_router)
    app.include_router(battery_audit_router)
    app.include_router(resources_router)
    app.include_router(catalog_status_router)
    app.include_router(logical_datasets_router)
    app.include_router(selections_router)
    app.include_router(splits_router)
    app.include_router(scheduler_router)
    app.include_router(scheduler_jobs_router)
    app.include_router(components_router)
    app.include_router(artifacts_router)
    app.include_router(checkpoints_router)
    app.include_router(results_router)
    app.include_router(analysis_router)
    app.include_router(domain_shift_router)
    app.include_router(single_model_router)
    app.include_router(validated_experiments_router)
    app.include_router(exports_router)
    app.include_router(training_router)

    @app.get("/api/v1/health", response_model=Envelope[dict[str, str]], tags=["service"])
    def health() -> dict[str, object]:
        return {"data": {"service": "data", "status": "ready"}}

    # Probes and port forwarders conventionally look for the health endpoint at the
    # site root; keep it out of the public API contract.
    @app.get(
        "/health",
        response_model=Envelope[dict[str, str]],
        tags=["service"],
        include_in_schema=False,
    )
    def root_health() -> dict[str, object]:
        return {"data": {"service": "data", "status": "ready"}}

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
            first = request.url.path.strip("/").split("/", 1)[0]
            # The single-page application owns every GET outside the reserved API
            # prefixes. Doing this in the 404 handler (instead of a catch-all route)
            # keeps later routes working and leaves the OpenAPI document unchanged.
            if first not in RESERVED_PREFIXES:
                return _ui_response(configuration.ui_dist, request, request.url.path)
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

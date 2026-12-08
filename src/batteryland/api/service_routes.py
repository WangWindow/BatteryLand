"""Health endpoints and static UI serving at the application edge."""

from __future__ import annotations

import mimetypes
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, PlainTextResponse, Response

from batteryland.api.compression import STATIC_GZIP, accepts_gzip, is_compressible_path
from batteryland.api.schemas import Envelope
from batteryland.common.storage import require_within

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
        if require_within(candidate, ui_dist) and candidate.is_file():
            cache = IMMUTABLE_CACHE if normalized.startswith("assets/") else NO_CACHE
            return _file_response(candidate, request=request, cache_control=cache)
    return _file_response(entry, request=request, cache_control=NO_CACHE)


def ui_fallback(ui_dist: Path, request: Request) -> Response | None:
    """Return the SPA answer for a client route, or None for the API namespaces."""
    first = request.url.path.strip("/").split("/", 1)[0]
    # The single-page application owns every GET outside the reserved API
    # prefixes. Doing this in the 404 handler (instead of a catch-all route)
    # keeps later routes working and leaves the OpenAPI document unchanged.
    if first in RESERVED_PREFIXES:
        return None
    return _ui_response(ui_dist, request, request.url.path)


def register_service_routes(app: FastAPI) -> None:
    """Register the health endpoints that are not part of a domain router."""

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

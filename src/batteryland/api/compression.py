"""Response compression shared by the API and the built single-page UI.

API JSON is compressed on the fly by Starlette's gzip middleware. Hashed UI
assets never change for a given URL, so their compressed bytes are produced once
and reused; the same cache also covers the entry page and other compressible
files copied into the build. Already-compressed media types are served
untouched.
"""

from __future__ import annotations

import gzip
import mimetypes
import threading
from pathlib import Path

from starlette.datastructures import Headers, MutableHeaders
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES, GZipMiddleware
from starlette.types import ASGIApp, Receive, Scope, Send

# Above this size a single cached asset is not kept: the UI bundles are far
# smaller, and a stray large download should not grow process memory.
MAX_CACHED_FILE_BYTES = 32 * 1024 * 1024
MAX_CACHE_BYTES = 128 * 1024 * 1024
JSON_TYPES = frozenset(
    {
        "application/javascript",
        "application/json",
        "application/manifest+json",
        "application/wasm",
        "application/xml",
        "application/x-javascript",
        "image/svg+xml",
        "text/javascript",
    }
)


def accepts_gzip(header: str | None) -> bool:
    """Whether an Accept-Encoding value allows gzip, honouring ``q=0``."""
    if not header:
        return False
    explicit: float | None = None
    wildcard: float | None = None
    for part in header.split(","):
        token, _, parameters = part.strip().partition(";")
        token = token.strip().lower()
        quality = 1.0
        for parameter in parameters.split(";"):
            name, _, value = parameter.partition("=")
            if name.strip().lower() != "q":
                continue
            try:
                quality = float(value)
            except ValueError:
                quality = 0.0
        if token == "gzip":
            explicit = quality
        elif token == "*":
            wildcard = quality
    if explicit is not None:
        return explicit > 0
    return wildcard is not None and wildcard > 0


def is_compressible_media_type(media_type: str | None) -> bool:
    """Text-like media types where gzip usually pays for itself."""
    if not media_type:
        return False
    base = media_type.partition(";")[0].strip().lower()
    return (
        base in JSON_TYPES
        or base.startswith("text/")
        or base.endswith("+json")
        or base.endswith("+xml")
    )


def is_compressible_path(path: Path) -> bool:
    """Compressible unless the file itself is already a compressed container."""
    media_type, encoding = mimetypes.guess_type(path.name)
    return encoding is None and is_compressible_media_type(media_type)


class StaticGZipCache:
    """Gzip results for UI files, keyed on path and file identity."""

    def __init__(
        self,
        *,
        max_file_bytes: int = MAX_CACHED_FILE_BYTES,
        max_bytes: int = MAX_CACHE_BYTES,
    ) -> None:
        self.max_file_bytes = max_file_bytes
        self.max_bytes = max_bytes
        self._entries: dict[Path, tuple[int, int, bytes]] = {}
        self._total = 0
        self._lock = threading.Lock()

    def compressed(self, path: Path) -> bytes | None:
        """Return cached gzip bytes, compressing the file on first use.

        ``None`` means the file is too large to cache; the caller should serve
        the original file and let the on-the-fly middleware handle it.
        """
        try:
            stat = path.stat()
        except OSError:
            return None
        key = path
        with self._lock:
            entry = self._entries.get(key)
            if entry is not None and entry[0] == stat.st_mtime_ns and entry[1] == stat.st_size:
                return entry[2]
        if stat.st_size > self.max_file_bytes:
            return None
        try:
            original = path.read_bytes()
        except OSError:
            return None
        body = gzip.compress(original, compresslevel=6, mtime=0)
        with self._lock:
            previous = self._entries.pop(key, None)
            if previous is not None:
                self._total -= len(previous[2])
            if self._total + len(body) > self.max_bytes:
                return body
            self._entries[key] = (stat.st_mtime_ns, stat.st_size, body)
            self._total += len(body)
        return body

    def clear(self) -> None:
        with self._lock:
            self._entries.clear()
            self._total = 0


STATIC_GZIP = StaticGZipCache()


class NegotiatedGZipMiddleware(GZipMiddleware):
    """Starlette gzip with correct ``q=0`` / ``*`` negotiation.

    Starlette checks whether the literal token ``gzip`` appears in the header.
    This wrapper only compresses when :func:`accepts_gzip` agrees, and rewrites
    a wildcard-only header so the wrapped middleware also picks gzip.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        minimum_size: int = 500,
        compresslevel: int = 9,
        thread_minimum_size: int = 128 * 1024,
        exclude_content_types: tuple[str, ...] = DEFAULT_EXCLUDED_CONTENT_TYPES,
    ) -> None:
        super().__init__(
            app,
            minimum_size=minimum_size,
            compresslevel=compresslevel,
            thread_minimum_size=thread_minimum_size,
            exclude_content_types=exclude_content_types,
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        header = Headers(scope=scope).get("accept-encoding", "")
        if not accepts_gzip(header):
            await self.app(scope, receive, send)
            return
        if "gzip" not in header.lower():
            scope = {**scope, "headers": list(scope["headers"])}
            MutableHeaders(scope=scope)["accept-encoding"] = f"{header}, gzip"
        await super().__call__(scope, receive, send)

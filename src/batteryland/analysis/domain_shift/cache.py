"""Feature-frame cache helpers used by the domain-shift services.

The portable format lives in :mod:`batteryland.common.feature_cache` so the
provider's embedding worker can write frames without importing an application
service.  This module keeps the established import path for the core.
"""

from batteryland.common.feature_cache import (
    CACHE_FORMAT_VERSION,
    cache_usable,
    load_frame,
    save_frame,
)

__all__ = ["CACHE_FORMAT_VERSION", "cache_usable", "load_frame", "save_frame"]

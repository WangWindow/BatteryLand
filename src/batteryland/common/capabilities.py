"""Check host facilities that subprocess supervision and worker limits need.

These checks are intentionally made at the point a feature is used, not at import
time: a backend that only serves data should still start on a host without POSIX
process groups or address-space limits.
"""

import os

try:
    import resource as _resource
except ImportError:  # pragma: no cover - non-POSIX hosts
    _resource = None


class UnsupportedPlatformError(RuntimeError):
    """A requested feature needs facilities this host does not provide."""


def missing_process_facilities() -> list[str]:
    return [name for name in ("setsid", "killpg", "nice") if not hasattr(os, name)]


def missing_resource_facilities() -> list[str]:
    if _resource is None:
        return ["resource module"]
    return [] if hasattr(_resource, "RLIMIT_AS") else ["RLIMIT_AS"]


def require_process_groups() -> None:
    """Refuse process-group supervision when the host cannot provide it."""
    missing = missing_process_facilities()
    if missing:
        raise UnsupportedPlatformError(
            "Process-group supervision requires POSIX process groups; this host is "
            f"missing: {', '.join(missing)}"
        )


def require_resource_limits() -> None:
    """Refuse limited analysis workers when address-space limits are unavailable."""
    missing = missing_resource_facilities()
    if missing:
        raise UnsupportedPlatformError(
            "Battery analysis requires address-space limits; this host is missing: "
            f"{', '.join(missing)}"
        )

"""One stored timestamp format for the whole platform."""

from datetime import UTC, datetime


def utc_now() -> str:
    """Return the current UTC time in the platform's ISO-8601 format."""
    return datetime.now(UTC).isoformat()

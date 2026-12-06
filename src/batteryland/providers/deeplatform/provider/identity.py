"""Verify the pinned DeepPlatform provider by content, without git metadata."""

from pathlib import Path

from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform.provider_manifest import (
    ManifestError,
    provider_revision,
    verify,
)

PROVIDER_COMMIT = provider_revision()


def verify_identity(provider_root: Path) -> str:
    """Return the pinned revision id after verifying every covered file."""
    root = Path(provider_root)
    if not root.is_dir():
        raise DomainError("provider_unavailable", "Training provider checkout cannot be verified")
    try:
        return verify(root)
    except ManifestError as exc:
        raise DomainError("integration_precondition_failed", str(exc)) from exc

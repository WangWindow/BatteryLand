"""Framework-agnostic records exchanged with a training provider.

The core services never see a framework object.  A provider returns these plain
records (or dictionaries with a provider-owned shape) and BatteryLand stores or
forwards them unchanged.
"""

from __future__ import annotations

from dataclasses import dataclass

from batteryland.common.types import Record

# Origin stored on artifacts produced by a provider run.  It is deliberately
# framework-neutral: the core database must not name the training backend.
PROCESS_ORIGIN = "provider_process"

# Rows written before the adapter split named the framework directly.  They
# still describe provider output, so reads accept them; nothing writes them.
LEGACY_PROCESS_ORIGIN = "deeplatform_process"


def is_process_origin(origin: object) -> bool:
    """Whether a stored artifact origin identifies provider-run output."""
    return origin == PROCESS_ORIGIN or origin == LEGACY_PROCESS_ORIGIN


# A provider-owned execution record.  BatteryLand writes it to a receipt and
# passes it back to the provider, so it intentionally stays a mapping with the
# same on-disk shape as before the adapter split.
type PreparedRun = Record
type ProcessReceipt = Record


@dataclass(frozen=True, slots=True)
class TaskDescriptor:
    """What a task needs from the platform and what it produces."""

    kind: str
    requires_checkpoint: bool
    evaluation_only: bool


@dataclass(frozen=True, slots=True)
class Decision:
    """One evaluation of a provider's data and split rules."""

    supported: bool
    limitations: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class ProviderFacts:
    """Identity printed by the startup log and used in receipts."""

    name: str
    revision: str
    # Startup maintenance the provider performed (for example pruned runtime
    # revisions) so the deployment summary can report it.
    notes: tuple[str, ...] = ()

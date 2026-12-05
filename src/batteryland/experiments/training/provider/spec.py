"""Declarative description of everything the provider integration overrides.

Provider-owned folders are declared once in :mod:`provider_manifest` because
that module is also loaded by the standalone bridge.  This module adds the
BatteryLand-owned runtime seeds without repeating those folder names.
"""

from dataclasses import dataclass
from pathlib import Path

from batteryland.experiments.training.provider_manifest import (
    COPIED_SOURCE_FOLDERS,
    DATA_FOLDERS,
    IMPORTED_SOURCE_FOLDERS,
    LOCAL_SEED_OVERRIDES,
)

__all__ = [
    "BATTERYLAND_COMPONENT_PATHS",
    "CATALOG_SOURCE_FOLDERS",
    "COPIED_SOURCE_FOLDERS",
    "DATA_FOLDERS",
    "IMPORTED_SOURCE_FOLDERS",
    "LOCAL_SEEDS",
    "RUNTIME_PACKAGES",
    "SEED_DIRECTORY",
    "UPLOADED_SOURCE_ROOT",
    "WORKSPACE_DATA_FOLDERS",
    "LocalSeed",
]

RUNTIME_PACKAGES = COPIED_SOURCE_FOLDERS
SEED_DIRECTORY = Path("runtime_seed")
# Runtime folders whose Python sources define the component catalog.
CATALOG_SOURCE_FOLDERS = ("components", "task")
UPLOADED_SOURCE_ROOT = Path("components/uploaded")
# ``data_split`` stays provider-owned; the execution workspace only stages the
# label metadata the factories read from disk.
WORKSPACE_DATA_FOLDERS = tuple(folder for folder in DATA_FOLDERS if folder != "data_split")

# Provider components that BatteryLand replaces with its own implementation.
BATTERYLAND_COMPONENT_PATHS = frozenset(
    {
        "components/datafactory/batterylife_custom.py",
        "components/datafactory/batteryland_xq_raw_root.py",
    }
)


@dataclass(frozen=True, slots=True)
class LocalSeed:
    """One file BatteryLand publishes over, or in addition to, the provider."""

    source: Path
    destination: Path
    replaces: str | None
    reason: str


LOCAL_SEEDS = (
    LocalSeed(
        source=Path("components/datafactory/batterylife_custom.py"),
        destination=Path("components/datafactory/batterylife_custom.py"),
        replaces=None,
        reason=(
            "adds BatteryLandBatteryLifeDatasetFactory, which reads the split file "
            "the platform injects and rejects duplicate split keys"
        ),
    ),
    LocalSeed(
        source=Path("components/datafactory/batteryland_xq_raw_root.py"),
        destination=Path("components/datafactory/batteryland_xq_raw_root.py"),
        replaces="components/datafactory/BatteryLifeXQDateset.py (RAW_ROOT, cache key and split)",
        reason=(
            "points the XQ factory at the per-experiment raw pool and split file and "
            "keeps cache keys stable across per-experiment workspaces"
        ),
    ),
    LocalSeed(
        source=Path("utils/sync_flat_symlinks.py"),
        destination=Path("utils/sync_flat_symlinks.py"),
        replaces="utils/sync_flat_symlinks.py",
        reason=(
            "restricts the flat data view to the staged experiment pool and the "
            "configured source-root allowlist"
        ),
    ),
)

# Files the manifest must ignore because BatteryLand always publishes its own
# version over them.
_OVERLAID_SEEDS = frozenset(
    seed.destination.as_posix()
    for seed in LOCAL_SEEDS
    if seed.replaces == seed.destination.as_posix()
)
if _OVERLAID_SEEDS != LOCAL_SEED_OVERRIDES:
    raise RuntimeError("Provider manifest seed overrides disagree with provider.spec")

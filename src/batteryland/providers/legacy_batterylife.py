"""The older upstream BatteryLife source layout selected by an explicit root.

``BATTERYLAND_BATTERYLIFE_ROOT`` points at an upstream BatteryLife checkout
whose model modules live in ``models/`` and whose curve loader lives in
``data_provider/data_loader.py``.  This layout is provider-adjacent knowledge,
so it stays beside the plugins instead of inside the backend core.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True, slots=True)
class SourceLayout:
    """Relative locations of everything needed to resolve one model source."""

    models: Path
    loader: Path
    packages: tuple[Path, ...]


LEGACY_LAYOUT = SourceLayout(
    models=Path("models"),
    loader=Path("data_provider/data_loader.py"),
    packages=(Path("layers"), Path("utils"), Path("core/register")),
)


def legacy_layout(root: Path) -> SourceLayout | None:
    """Return the upstream layout when ``root`` has a ``models/`` directory."""
    return LEGACY_LAYOUT if (root / LEGACY_LAYOUT.models).is_dir() else None

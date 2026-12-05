"""Point BatteryLifeXQDateset at the experiment-managed raw file pool."""

from __future__ import annotations

import os
from pathlib import Path

from components.datafactory import BatteryLifeXQDateset as _factory

_root = os.environ.get("BATTERYLAND_XQ_RAW_ROOT")
if _root:
    _factory.RAW_ROOT = Path(_root)

_key = getattr(_factory, "_key", None)
if callable(_key):

    def _stable_key(items):
        """Resolve staged battery links so cache keys survive per-experiment workspaces."""
        assert _key is not None
        return _key(
            [
                str(Path(item).resolve())
                if isinstance(item, str) and item.endswith(".pkl")
                else item
                for item in items
            ]
        )

    vars(_factory)["_key"] = _stable_key

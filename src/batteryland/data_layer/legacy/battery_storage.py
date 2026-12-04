"""Compress and load trusted BatteryLife pickles for the legacy display pages.

Only use this module with trusted files: both formats contain Python pickle data.
The BLQ1 representation preserves metadata and cycle numbers, while rounding
sampled signals. It is not a scientific or archival replacement for the source.
The read path is shared with the platform analysis worker through
``batteryland.datasets.analysis.rules``.
"""

from __future__ import annotations

import lzma
import os
import pickle
from pathlib import Path

import numpy as np

# Re-exported for the legacy pages and scripts that import this module directly.
from batteryland.datasets.analysis.rules import (
    MAGIC,
    STEPS,
    SUFFIX,
    cell_files,
    load_cell,
    logical_name,
    resolve_cell_path,
)

__all__ = [
    "MAGIC",
    "STEPS",
    "SUFFIX",
    "cell_files",
    "load_cell",
    "logical_name",
    "resolve_cell_path",
    "write_compressed",
]


def _encode_series(values, step):
    if not isinstance(values, (list, tuple, np.ndarray)) or not len(values):
        return values, False
    try:
        array = np.asarray(values)
    except TypeError, ValueError, OverflowError:
        return values, False
    if array.ndim != 1 or array.dtype.kind not in "fiu":
        return values, False
    array = array.astype(np.float64)
    if not np.all(np.isfinite(array)):
        return values, False
    scaled = array / step
    if not np.all(np.abs(scaled) < 2**62):
        return values, False
    rounded = np.rint(scaled).astype("<i8")
    first = int(rounded[0])
    deltas = np.diff(rounded)
    if len(deltas) and np.max(np.abs(deltas)) < 2**31:
        code = "i4"
        payload = deltas.astype("<i4").tobytes()
    else:
        code = "i8"
        payload = deltas.astype("<i8").tobytes()
    return (len(rounded), first, code, payload), True


def write_compressed(data: dict, destination: Path, preset: int = 3):
    """Encode an already-loaded cell; caller writes only to a new output tree."""
    if not isinstance(data, dict) or not isinstance(data.get("cycle_data"), list):
        raise ValueError("Expected BatteryLife cycle_data list")
    if destination.exists():
        raise FileExistsError(destination)
    encoded = 0
    for cycle in data["cycle_data"]:
        if not isinstance(cycle, dict):
            continue
        for field, step in STEPS.items():
            if field not in cycle:
                continue
            value, changed = _encode_series(cycle[field], step)
            if changed:
                cycle[field] = {"__blq1__": value}
                encoded += 1
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(destination.name + ".tmp")
    try:
        with lzma.open(temporary, "wb", preset=preset) as stream:
            pickle.dump((MAGIC, data), stream, protocol=pickle.HIGHEST_PROTOCOL)
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    return encoded

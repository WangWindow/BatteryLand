"""Synthetic BatteryLife cells for analysis worker and API tests."""

from __future__ import annotations

import hashlib
import json
import lzma
import os
import pickle
from pathlib import Path
from typing import Any

import numpy as np

from batteryland.datasets.batteries.reading import cell_io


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


def write_compressed_cell(data: dict[str, Any], destination: Path, preset: int = 3) -> Path:
    """Write a BLQ1 compressed display copy for worker tests."""
    if not isinstance(data, dict) or not isinstance(data.get("cycle_data"), list):
        raise ValueError("Expected BatteryLife cycle_data list")
    encoded = 0
    for cycle in data["cycle_data"]:
        if not isinstance(cycle, dict):
            continue
        for field, step in cell_io.STEPS.items():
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
            pickle.dump((cell_io.MAGIC, data), stream, protocol=pickle.HIGHEST_PROTOCOL)
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    return destination


def rounded_value(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, float):
        return round(value, 6)
    if isinstance(value, dict):
        return {key: rounded_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [rounded_value(item) for item in value]
    return value


def canonical_digest(value) -> str:
    """Hash a JSON-like payload with stable ordering and six-decimal rounding."""
    encoded = json.dumps(
        rounded_value(value),
        ensure_ascii=False,
        separators=(",", ":"),
        sort_keys=True,
    )
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()

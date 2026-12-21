"""Build a bounded table per cell with the restricted BatteryLife reader."""

import sys
from pathlib import Path

import numpy as np
import polars as pl

from ..data.batterylife import load_cell
from ..data.signals import number
from .physical import extract_cycle_features


def _selected(total: int, start: int, stride: int, limit: int) -> np.ndarray:
    positions = np.arange(start, total, stride, dtype=np.int32)
    if 0 < limit < len(positions):
        positions = positions[
            np.linspace(0, len(positions) - 1, limit, dtype=np.int64)
        ]
    return positions


def _measure(records, positions, nominal, output: Path):
    rows = []
    for i in positions:
        record = records[i]
        if not isinstance(record, dict):
            continue
        try:
            row = extract_cycle_features(record, nominal)
        except (TypeError, ValueError, ArithmeticError):
            continue
        rows.append(
            {
                "position": int(i) + 1,
                "cycle": number(record.get("cycle_number")),
                "nominal_capacity_Ah": nominal,
                **row,
            }
        )
    if not rows:
        return False
    frame = pl.DataFrame(
        rows,
        schema_overrides={
            "cycle": pl.Float64,
            "nominal_capacity_Ah": pl.Float64,
        },
        infer_schema_length=None,
    )
    frame.fill_nan(None).write_parquet(
        output, compression="zstd", compression_level=2
    )
    return True


def _windows(
    name: str,
    records,
    positions,
    nominal,
    cycles: int,
    points: int,
    output: Path,
):
    """Keep each cycle once across overlapping observation windows."""
    from components.datafactory import curves

    if not nominal or nominal <= 0 or not len(positions):
        return False
    if len(records) * 3 * points > 64 * 1024**2:
        raise MemoryError("Reduce the window or signal sample count")
    used = np.zeros(len(records), dtype=bool)
    for end in positions:
        used[end + 1 - cycles : end + 1] = True
    inputs = np.zeros((len(records), 3, points), dtype="<f4")
    valid = np.zeros(len(records), dtype=bool)
    for index in np.flatnonzero(used):
        if not isinstance(records[index], dict):
            continue
        try:
            inputs[index] = curves.cycle_curve(
                name, curves.cycle_records(records[index]), nominal, points
            )
        except (KeyError, TypeError, ValueError):
            continue
        valid[index] = np.isfinite(inputs[index]).all()
    ends = np.asarray(
        [i for i in positions if valid[i + 1 - cycles : i + 1].all()],
        dtype=np.int32,
    )
    if not len(ends):
        return False
    numbers = np.array(
        [number(records[i].get("cycle_number")) for i in ends], dtype=np.float64
    )
    np.savez_compressed(
        output, inputs=inputs, ends=ends, numbers=numbers, nominal=nominal
    )
    return True


def extract(
    digest: str,
    name: str,
    index: int,
    stride: int,
    limit: int,
    cycles: int,
    points: int,
) -> bool:
    cell = load_cell(sys.stdin.buffer, digest)
    records = cell["cycle_data"]
    nominal = number(cell.get("nominal_capacity_in_Ah"))
    positions = _selected(len(records), max(0, cycles - 1), stride, limit)
    if cycles:
        from components.datafactory.curves import nominal_capacity

        return _windows(
            name,
            records,
            positions,
            nominal_capacity(name, cell),
            cycles,
            points,
            Path(f"{index}.npz"),
        )
    return _measure(records, positions, nominal, Path(f"{index}.parquet"))

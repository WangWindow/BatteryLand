"""Store cell signals in bounded Parquet parts and read exact sample windows."""

import re
from pathlib import Path

import numpy as np

from batteryland_compute.analysis.observations import WindowAudit
from batteryland_compute.analysis.quality import QualityReport
from batteryland_compute.analysis.sampling import envelope, hidden_gaps
from batteryland_compute.data.batterylife import metadata
from batteryland_compute.data.signals import CHANNELS, cycle_columns, number

_PART_ROWS = 262_144


def _peak(values: np.ndarray) -> float | None:
    if not np.isfinite(values).any():
        return None
    return float(np.nanmax(values))


def _write_part(blocks: list[dict], part: int) -> None:
    import polars as pl

    columns = {
        name: np.concatenate([block[name] for block in blocks])
        for name in blocks[0]
    }
    frame = pl.DataFrame(columns, nan_to_null=True)
    frame.write_parquet(
        f"{part}.parquet", compression="zstd", row_group_size=32_768
    )


def analyze_cell(cell: dict, *, write_signals: bool) -> dict:
    """Collect a compact report, writing Parquet only for a curve request."""
    quality = QualityReport()
    audit = WindowAudit()
    summaries = []
    numbers = []
    capacities = []
    blocks = []
    part = rows = 0
    for index, cycle in enumerate(cell["cycle_data"]):
        if not isinstance(cycle, dict):
            raise ValueError("Invalid cycle record")
        arrays = cycle_columns(cycle)
        cycle_number = number(cycle.get("cycle_number"))
        present = [
            key for key, column in arrays.items() if np.isfinite(column).any()
        ]
        quality.observe(cycle_number, arrays, present)
        audit.observe(cycle, cycle_number, arrays)
        discharge = _peak(arrays["dischargeAh"])
        if not write_signals:
            numbers.append(cycle_number)
            capacities.append(discharge)
            continue
        times = arrays["timeS"]
        count = len(times)
        # Use sample order for resets or gaps. Retain the original time column.
        timed = bool(
            count > 1
            and np.isfinite(times).all()
            and np.all(times[1:] >= times[:-1])
            and times[-1] > times[0]
        )
        summaries.append(
            {
                "number": cycle_number,
                "points": count,
                "part": part if count else None,
                "dischargeAh": discharge,
                "chargeAh": _peak(arrays["chargeAh"]),
                "durationS": float(times[-1] - times[0]) if timed else None,
                "channels": present,
            }
        )
        if not count:
            continue
        blocks.append(
            {
                "cycle": np.full(count, index, dtype=np.uint32),
                "sample": np.arange(count, dtype=np.uint32),
                **arrays,
            }
        )
        rows += count
        if rows >= _PART_ROWS:
            _write_part(blocks, part)
            blocks.clear()
            rows = 0
            part += 1
    if blocks:
        _write_part(blocks, part)
    profile = {
        "metadata": metadata(cell),
        "quality": quality.export(),
        "audit": audit.export(cell),
    }
    if not write_signals:
        return {
            **profile,
            "trajectory": {"numbers": numbers, "capacities": capacities},
        }
    if not quality.points:
        raise ValueError("No recorded signals")
    return {**profile, "cycles": summaries}


def read_samples(
    digest: str, part: int, cycle: int, start: int, end: int, channels=CHANNELS
):
    """Project only requested Parquet columns with the cycle predicate."""
    import polars as pl

    if not re.fullmatch("[a-f0-9]{64}", digest) or type(part) is not int:
        raise ValueError("Invalid cache reference")
    if not 0 <= start < end:
        raise ValueError("Invalid sample window")
    frame = (
        pl.scan_parquet(Path(digest) / f"{part}.parquet", glob=False)
        .filter(
            (pl.col("cycle") == cycle)
            & pl.col("sample").is_between(start, end, closed="left")
        )
        .select("sample", *channels)
        .collect()
    )
    if frame.height != end - start:
        raise ValueError("Incomplete Parquet window")
    return frame


def read_window(
    digest: str, part: int, cycle: int, start: int, end: int, budget: int
) -> dict:
    """Read [start, end) from a cycle and return original sample identities."""
    if not 64 <= budget <= 4096:
        raise ValueError("Invalid budget")
    frame = read_samples(digest, part, cycle, start, end)
    columns = {key: frame[key].to_numpy() for key in CHANNELS}
    positions = envelope(columns, budget)
    return {
        "samples": frame["sample"].gather(positions).to_list(),
        "values": {
            key: frame[key].gather(positions).to_list() for key in CHANNELS
        },
        "breaks": {
            key: hidden_gaps(values, positions)
            for key, values in columns.items()
        },
    }

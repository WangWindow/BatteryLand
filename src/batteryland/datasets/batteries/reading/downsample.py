"""Shape-preserving downsampling over positions shared by several series.

The API returns cycle-indexed signals as parallel arrays. Downsampling must keep
the arrays aligned, so this module selects a single index list and every series
is sliced with it. Positions are chosen from the original data (no interpolation)
and always keep the first and last point plus the global minimum and maximum of
each series when the budget allows it. The remaining budget comes from per-bucket
minimum/maximum selection on the primary series, which preserves peaks and
troughs that a plain stride would miss.
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from typing import TypeGuard

Series = Sequence[float | int | None]


def _is_finite_number(value: object) -> TypeGuard[int | float]:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _extrema(values: Series) -> tuple[int, int] | None:
    """First index of the minimum and of the maximum finite value."""
    lowest_index = highest_index = None
    lowest: float | int | None = None
    highest: float | int | None = None
    for index, value in enumerate(values):
        if not _is_finite_number(value):
            continue
        if lowest is None:
            lowest = value
            lowest_index = index
        elif value < lowest:
            lowest = value
            lowest_index = index
        if highest is None:
            highest = value
            highest_index = index
        elif value > highest:
            highest = value
            highest_index = index
    if lowest_index is None or highest_index is None:
        return None
    return lowest_index, highest_index


def _bucket_extrema(values: Series, start: int, stop: int) -> tuple[int, int] | None:
    """First indices of the minimum and maximum finite value in ``[start, stop)``."""
    lowest_index = highest_index = None
    lowest: float | int | None = None
    highest: float | int | None = None
    for index in range(start, stop):
        value = values[index]
        if not _is_finite_number(value):
            continue
        if lowest is None:
            lowest = value
            lowest_index = index
        elif value < lowest:
            lowest = value
            lowest_index = index
        if highest is None:
            highest = value
            highest_index = index
        elif value > highest:
            highest = value
            highest_index = index
    if lowest_index is None or highest_index is None:
        return None
    return lowest_index, highest_index


def downsample_positions(
    series: Sequence[Series],
    max_points: int,
    *,
    primary: int = 0,
) -> list[int]:
    """Return at most ``max_points`` original indices, common to every series.

    ``primary`` names the series used for per-bucket min/max selection; all
    series still contribute their own global extrema. With fewer than
    ``2 * len(series) + 2`` points the global extrema can no longer all fit;
    first and last plus as many extrema as possible are kept.
    """
    if not series:
        return []
    length = len(series[0])
    if any(len(values) != length for values in series):
        raise ValueError("Every series must have the same length")
    if max_points < 1:
        raise ValueError("max_points must be at least 1")
    if length <= max_points:
        return list(range(length))

    selected: list[int] = []
    chosen: set[int] = set()

    def add(index: int | None) -> None:
        if index is None or index in chosen or len(selected) >= max_points:
            return
        chosen.add(index)
        selected.append(index)

    add(0)
    add(length - 1)
    order = [primary] + [index for index in range(len(series)) if index != primary]
    for index in order:
        extrema = _extrema(series[index])
        if extrema is not None:
            add(extrema[0])
            add(extrema[1])

    remaining = max_points - len(selected)
    if remaining > 0:
        buckets = max(1, remaining // 2)
        primary_values = series[primary] if primary < len(series) else series[0]
        for bucket in range(buckets):
            start = 1 + (bucket * (length - 2)) // buckets
            stop = 1 + ((bucket + 1) * (length - 2)) // buckets
            if stop <= start:
                continue
            extrema = _bucket_extrema(primary_values, start, stop)
            if extrema is None:
                continue
            add(extrema[0])
            add(extrema[1])

    # Duplicate or missing extrema can leave part of the budget unused. Fill it
    # evenly instead of biasing the result towards one end.
    if len(selected) < max_points:
        slots = max_points - len(selected) + 1
        step = max(1, (length - 2) // slots)
        for index in range(1, length - 1, step):
            if len(selected) >= max_points:
                break
            add(index)

    selected.sort()
    return selected


def downsample_series(
    series: Sequence[Series],
    max_points: int,
    *,
    primary: int = 0,
) -> tuple[list[list[float | int | None]], dict[str, int | bool]]:
    """Slice every series with one shared position list and describe the result."""
    positions = downsample_positions(series, max_points, primary=primary)
    original_count = len(series[0]) if series else 0
    return (
        [[values[index] for index in positions] for values in series],
        {
            "max_points": max_points,
            "downsampled": len(positions) < original_count,
            "original_count": original_count,
            "returned_count": len(positions),
        },
    )

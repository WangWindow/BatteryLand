"""Display-only sampling. Return positions into the original signal window."""

import numpy as np


def envelope(columns: dict[str, np.ndarray], budget: int) -> np.ndarray:
    """Share one ordered set of endpoints and per-channel extrema per bucket."""
    length = len(next(iter(columns.values())))
    if length <= budget:
        return np.arange(length)
    active = [
        column for column in columns.values() if np.isfinite(column).any()
    ]
    buckets = (budget - 2) // max(2, 2 * len(active))
    if not active:
        return np.linspace(0, length - 1, budget, dtype=np.int64)
    width = (length - 2 + buckets - 1) // buckets
    starts = np.arange(1, length - 1, width)
    positions = [np.array([0, length - 1])]
    for column in active:
        tail = len(starts) * width - (length - 2)
        blocks = np.pad(
            column[1:-1], (0, tail), constant_values=np.nan
        ).reshape(-1, width)
        valid = np.isfinite(blocks)
        used = valid.any(axis=1)
        low = np.where(valid, blocks, np.inf).argmin(axis=1)
        high = np.where(valid, blocks, -np.inf).argmax(axis=1)
        positions.extend(((starts + low)[used], (starts + high)[used]))
    extrema = np.unique(np.concatenate(positions))
    # Monotone channels frequently share extrema. Spend the spare budget
    # on evenly distributed original samples, never interpolated values.
    remaining = budget - len(extrema)
    if remaining == 0:
        return extrema
    grid = np.linspace(0, length - 1, budget, dtype=np.int64)
    unused = np.setdiff1d(grid, extrema, assume_unique=True)
    slots = np.linspace(0, len(unused) - 1, remaining, dtype=np.int64)
    return np.union1d(extrema, unused[slots])


def hidden_gaps(values: np.ndarray, positions: np.ndarray) -> list[int]:
    """Identify preview points that must not be connected to the prior point."""
    missing = np.isnan(values)
    if len(positions) == len(values) or not missing.any():
        return []
    skipped = np.logical_or.reduceat(missing, positions)[:-1]
    endpoints = missing[positions]
    cuts = skipped & ~endpoints[:-1] & ~endpoints[1:]
    return (np.flatnonzero(cuts) + 1).tolist()

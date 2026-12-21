"""Five-millivolt ICA with positive discharge magnitudes."""

from collections.abc import Iterator

import numpy as np
import polars as pl

_BIN = 0.005
_TOLERANCE = 0.10
_MIN_SAMPLES = 30
_MIN_BINS = 20


def _regions(mask: np.ndarray) -> Iterator[tuple[int, int]]:
    """Half-open runs of valid differences, not sample indices."""
    edges = np.flatnonzero(np.diff(mask, prepend=False, append=False))
    for start, end in edges.reshape(-1, 2):
        yield int(start), int(end)


def _stable(
    pairs: np.ndarray, current: np.ndarray
) -> Iterator[tuple[int, int]]:
    """Split when current drifts away from the phase's initial magnitude."""
    for start, stop in _regions(pairs):
        if stop - start + 1 < _MIN_SAMPLES:
            continue
        anchor = abs(current[start])
        for i in range(start + 2, stop + 1):
            if abs(abs(current[i]) - anchor) > _TOLERANCE * anchor:
                if i - start >= _MIN_SAMPLES:
                    yield start, i
                start = i - 1
                anchor = abs(current[start])
        if stop + 1 - start >= _MIN_SAMPLES:
            yield start, stop + 1


def _bins(frame: pl.DataFrame, channel: str, sign: int):
    """Keep the median and original index range for each bin."""
    buckets = (
        frame.group_by(((pl.col("voltageV") / _BIN) + 0.5).floor().alias("bin"))
        .agg(
            pl.col(channel).median().alias("capacity"),
            pl.col("sample").min().alias("first"),
            pl.col("sample").max().alias("last"),
        )
        .sort("bin")
    )
    indices = buckets["bin"].to_numpy()
    difference = sign * np.diff(buckets["capacity"].to_numpy())
    valid = (np.diff(indices) == 1) & (difference >= -1e-9)
    start, stop = max(
        _regions(valid), key=lambda pair: pair[1] - pair[0], default=(0, 0)
    )
    if stop - start < _MIN_BINS:
        return None
    bins = buckets.slice(start, stop - start + 1)
    return bins, np.maximum(0, difference[start:stop])


def binned(frame: pl.DataFrame, channel: str, sign: int) -> dict:
    """Split at phase changes, rejected differences and voltage gaps."""
    if frame.height < _MIN_SAMPLES:
        return {"reason": "samples"}
    time = frame["timeS"].to_numpy()
    voltage = frame["voltageV"].to_numpy()
    current = frame["currentA"].to_numpy()
    capacity = frame[channel].to_numpy()
    finite = np.isfinite(current)
    threshold = max(1e-9, float(np.abs(current[finite]).max(initial=0)) * 0.02)
    valid = (
        finite
        & np.isfinite(time)
        & np.isfinite(voltage)
        & np.isfinite(capacity)
        & (np.abs(current) >= threshold)
    )
    pairs = (
        valid[:-1]
        & valid[1:]
        & (np.signbit(current[:-1]) == np.signbit(current[1:]))
        & (np.diff(time) > 0)
        & (sign * np.diff(voltage) >= -_BIN)
        & (np.diff(capacity) >= -1e-9)
    )
    issue = "samples"
    best = None
    for start, stop in _stable(pairs, current):
        amps = np.abs(current[start:stop])
        typical = np.median(amps)
        if np.any(np.abs(amps - typical) > _TOLERANCE * typical):
            continue
        span = float(np.ptp(voltage[start:stop]))
        if issue == "samples":
            issue = "span"
        if span < 0.10 or np.ptp(capacity[start:stop]) <= 0:
            continue
        issue = "bins"
        result = _bins(frame.slice(start, stop - start), channel, sign)
        if result is None:
            continue
        bins, delta = result
        rank = (len(delta), span, stop - start)
        if best is None or rank > best[0]:
            best = rank, start, stop, bins, delta

    if best is None:
        return {"reason": issue}
    _, start, stop, bins, delta = best
    if len(delta) > 4096:
        return {"reason": "dense"}
    kernel = np.ones(5)
    slopes = np.convolve(delta / _BIN, kernel, mode="same") / np.convolve(
        np.ones_like(delta), kernel, mode="same"
    )
    first = bins["first"].to_list()
    last = bins["last"].to_list()
    indices = bins["bin"].to_list()
    return {
        "start": start,
        "end": stop - 1,
        "currentA": float(np.median(current[start:stop])),
        "available": int(valid.sum()),
        "intervals": [
            {
                "first": min(first[i], first[i + 1]),
                "last": max(last[i], last[i + 1]),
                "midpointV": round((indices[i] + 0.5) * _BIN, 5),
                "deltaV": sign * _BIN,
                "deltaAh": float(d),
                "slope": round(float(slopes[i]), 6),
            }
            for i, d in enumerate(delta)
        ],
    }

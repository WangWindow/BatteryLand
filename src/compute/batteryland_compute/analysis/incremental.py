"""Incremental capacity from measured, contiguous constant-current samples."""

from collections.abc import Iterator

import numpy as np

from batteryland_compute.data.parquet import read_samples

_MIN_POINTS = 8
_TOLERANCE = 0.05


def _segments(mask: np.ndarray) -> Iterator[tuple[int, int]]:
    """Inclusive indices of continuous true runs."""
    edges = np.flatnonzero(np.diff(mask, prepend=False, append=False))
    for start, stop in edges.reshape(-1, 2):
        if stop - start >= _MIN_POINTS:
            yield int(start), int(stop - 1)


def _stable_segment(
    valid: np.ndarray,
    current: np.ndarray,
    voltage: np.ndarray,
    capacity: np.ndarray,
    time: np.ndarray,
) -> tuple[int, int, float] | None:
    # A break starts a fresh run. Keep both samples at a regime boundary.
    delta_i = np.abs(np.diff(current))
    jumps = (
        (delta_i > _TOLERANCE * np.abs(current[:-1]))
        | (np.diff(time) < 0)
        | (np.diff(voltage) < -0.001)
        | (np.diff(capacity) < 0)
    )
    starts = valid & np.r_[True, (~valid[:-1]) | jumps]
    stops = valid & np.r_[(~valid[1:]) | jumps, True]
    left, right = np.flatnonzero(starts), np.flatnonzero(stops)
    enough = right - left >= _MIN_POINTS - 1
    best = None
    best_gain = 0.0
    for a, b in zip(left[enough], right[enough], strict=True):
        if capacity[b] - capacity[a] <= best_gain:
            continue
        # Anchor at half of the delivered capacity to avoid overweighting
        # a long constant-voltage tail. Reject a gradual current drift too.
        mid = capacity[a] + (capacity[b] - capacity[a]) / 2
        anchor = current[a + np.searchsorted(capacity[a : b + 1], mid)]
        plateau = np.abs(current[a : b + 1] - anchor) <= _TOLERANCE * anchor
        for i, j in _segments(plateau):
            first, last = int(a + i), int(a + j)
            gain = capacity[last] - capacity[first]
            if gain > best_gain and voltage[last] > voltage[first]:
                best_gain = float(gain)
                best = (first, last, float(anchor))
    return best


def incremental(
    digest: str,
    part: int,
    cycle: int,
    points: int,
    phase: str,
    stepMV: int,
    threshold: float,
    method: str = "measured",
) -> dict:
    """Derive ICA from the original cycle, independently of display sampling."""
    charging = phase == "charge"
    sign = 1 if charging else -1
    channel = "chargeAh" if charging else "dischargeAh"
    frame = read_samples(
        digest,
        part,
        cycle,
        0,
        points,
        ["timeS", "currentA", "voltageV", channel],
    )
    if method == "binned" and stepMV == 5:
        from batteryland_compute.analysis.incremental_bins import binned

        return binned(frame, channel, sign)
    if method != "measured":
        raise ValueError("Unknown incremental capacity method")
    time = frame["timeS"].to_numpy()
    current = sign * frame["currentA"].to_numpy()
    raw = frame["voltageV"].to_numpy()
    capacity = frame[channel].to_numpy()
    valid = (
        np.isfinite(current)
        & np.isfinite(raw)
        & np.isfinite(capacity)
        & (current >= threshold)
        & (raw > 0)
        & (capacity >= 0)
    )
    # When time is absent use sample order. Never bridge individual
    # missing timestamps in an otherwise timestamped record.
    if np.isfinite(time).any():
        valid &= np.isfinite(time)
    available = int(np.count_nonzero(valid))
    if available < _MIN_POINTS:
        return {"reason": "missing"}
    segment = _stable_segment(valid, current, sign * raw, capacity, time)
    if not segment:
        return {"reason": "unstable"}
    start, end, level = segment

    # Search first crossings using the running maximum. Always use actual
    # endpoint voltages in the denominator, including coarse sampling.
    progress = np.maximum.accumulate(sign * raw[start : end + 1])
    step = stepMV / 1000
    intervals = []
    first = start
    while first < end:
        last = start + int(np.searchsorted(progress, sign * raw[first] + step))
        if last > end:
            break
        if last <= first or len(intervals) >= 4096:
            return {"reason": "dense"}
        dv = float(raw[last] - raw[first])
        dq = float(capacity[last] - capacity[first])
        intervals.append(
            {
                "first": first,
                "last": last,
                "midpointV": float(raw[first] + dv / 2),
                "deltaV": dv,
                "deltaAh": dq,
                "slope": dq / dv,
            }
        )
        first = last
    if len(intervals) < 3:
        return {"reason": "short"}
    # The chart's voltage axis increases left-to-right, including discharge.
    if not charging:
        intervals.reverse()
    return {
        "start": start,
        "end": end,
        "currentA": sign * level,
        "available": available,
        "intervals": intervals,
    }

"""Build the compact relative-capacity trajectory stored with an analysis."""

from __future__ import annotations

import math

from batteryland.datasets.batteries.contract import MAX_TRAJECTORY_POINTS


def _thin_segment(segment, budget):
    if len(segment) <= budget:
        return segment
    if budget <= 2:
        return [segment[0], segment[-1]]
    if budget == 3:
        return [segment[0], segment[len(segment) // 2], segment[-1]]
    buckets = (budget - 2) // 2
    result = [segment[0]]
    for bucket in range(buckets):
        start = 1 + (bucket * (len(segment) - 2)) // buckets
        end = 1 + ((bucket + 1) * (len(segment) - 2)) // buckets
        part = segment[start:end]
        low = min(range(len(part)), key=lambda i: part[i][1])
        high = max(range(len(part)), key=lambda i: part[i][1])
        for index in sorted({low, high}):
            result.append(part[index])
    result.append(segment[-1])
    return result


def trajectory_points(summary):
    """Return sampled relative discharge capacity, preserving missing-cycle gaps."""
    baseline = summary.get("first_discharge_ah")
    if not isinstance(baseline, (int, float)) or not math.isfinite(baseline) or baseline <= 0:
        return None, "缺少有效的首个放电容量"
    segments, segment = [], []
    for row in summary["cycles"]:
        cycle, capacity = row[:2]
        valid = (
            isinstance(cycle, (int, float))
            and math.isfinite(cycle)
            and isinstance(capacity, (int, float))
            and math.isfinite(capacity)
            and capacity >= 0
        )
        if valid:
            segment.append([int(cycle), round(capacity / baseline * 100, 4)])
        elif segment:
            segments.append(segment)
            segment = []
    if segment:
        segments.append(segment)
    valid_count = sum(map(len, segments))
    if valid_count < 2:
        return None, "有效放电容量点少于两个"
    separators = max(0, len(segments) - 1)
    available = max(2, MAX_TRAJECTORY_POINTS - separators)
    if sum(min(2, len(part)) for part in segments) > available:
        return None, "容量记录断点过多，无法在展示上限内保留全部记录段"
    if valid_count > available:
        minimum = [min(2, len(part)) for part in segments]
        extra = max(0, available - sum(minimum))
        remaining = [len(part) - floor for part, floor in zip(segments, minimum, strict=False)]
        total_remaining = sum(remaining)
        budgets = [
            floor + (extra * rest // total_remaining if total_remaining else 0)
            for floor, rest in zip(minimum, remaining, strict=False)
        ]
        while sum(budgets) < available:
            candidate = max(
                (i for i in range(len(segments)) if budgets[i] < len(segments[i])),
                key=lambda i: len(segments[i]) - budgets[i],
                default=None,
            )
            if candidate is None:
                break
            budgets[candidate] += 1
        segments = [
            _thin_segment(part, budget) for part, budget in zip(segments, budgets, strict=False)
        ]
    points = []
    for part in segments:
        if points:
            points.append(None)
        points.extend(part)
    return points, None


def trajectory_arrays(summary) -> dict:
    """Encode trajectory points as parallel cycle/relative arrays with null gaps."""
    points, _ = trajectory_points(summary)
    if not points:
        return {"cycle": [], "relative": []}
    return {
        "cycle": [None if point is None else point[0] for point in points],
        "relative": [None if point is None else point[1] for point in points],
    }

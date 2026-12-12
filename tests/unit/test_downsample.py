"""Shared-position downsampling for cycle and trajectory series."""

import math

import pytest

from batteryland.datasets.batteries.reading.downsample import (
    downsample_positions,
    downsample_series,
)


def wave(length: int, *, offset: float = 0.0) -> list[float]:
    return [offset + math.sin(index / 7) * 10 + index / 100 for index in range(length)]


def test_positions_are_original_indices_shared_by_every_series() -> None:
    series = [list(range(1000)), wave(1000), wave(1000, offset=-3)]
    positions = downsample_positions(series, 40, primary=1)

    assert positions == sorted(set(positions))
    assert positions[0] == 0
    assert positions[-1] == 999
    for values in series:
        assert [values[index] for index in positions] == [values[index] for index in positions]


def test_returned_values_are_never_interpolated() -> None:
    series = [wave(500), wave(500, offset=2)]
    positions = downsample_positions(series, 25, primary=0)
    sampled, metadata = downsample_series(series, 25, primary=0)

    assert metadata == {
        "max_points": 25,
        "downsampled": True,
        "original_count": 500,
        "returned_count": len(positions),
    }
    assert len(positions) <= 25
    for output, values in zip(sampled, series, strict=True):
        assert output == [values[index] for index in positions]


def test_every_series_keeps_its_global_minimum_and_maximum() -> None:
    series = [wave(4000), wave(4000, offset=-7), wave(4000, offset=13)]
    positions = downsample_positions(series, 60, primary=1)

    for values in series:
        sampled = [values[index] for index in positions]
        finite = [value for value in values if value is not None]
        assert min(sampled) == min(finite)
        assert max(sampled) == max(finite)


def test_never_exceeds_the_requested_count() -> None:
    series = [wave(1000), wave(1000, offset=3)]
    for max_points in (1, 2, 3, 4, 5, 11, 99, 500, 999):
        positions = downsample_positions(series, max_points)
        assert len(positions) <= max_points
        assert positions == sorted(positions)
        assert len(positions) == len(set(positions))


def test_at_or_below_the_limit_is_a_no_op() -> None:
    series = [wave(120), wave(120, offset=3)]
    for max_points in (120, 121, 1000):
        positions = downsample_positions(series, max_points)
        assert positions == list(range(120))
        sampled, metadata = downsample_series(series, max_points)
        assert sampled == [list(values) for values in series]
        assert metadata["downsampled"] is False
        assert metadata["original_count"] == 120
        assert metadata["returned_count"] == 120


def test_missing_values_are_skipped_but_kept_when_they_are_the_endpoints() -> None:
    series = [[None, *wave(298), None], [None, *wave(298, offset=1), None]]
    positions = downsample_positions(series, 20, primary=1)

    assert positions[0] == 0
    assert positions[-1] == 299
    sampled = [values[index] for values in series for index in positions]
    assert any(value is None for value in sampled[::20])
    for values, output in zip(series, downsample_series(series, 20)[0], strict=True):
        assert output == [values[index] for index in positions]


def test_series_must_share_a_length_and_the_budget_must_be_positive() -> None:
    with pytest.raises(ValueError, match="same length"):
        downsample_positions([[1, 2, 3], [1, 2]], 2)
    with pytest.raises(ValueError, match="at least 1"):
        downsample_positions([[1, 2, 3]], 0)
    assert downsample_positions([], 10) == []

"""Describe recorded samples without repairing or interpolating them."""

from collections import defaultdict

import numpy as np

_CORE = ("timeS", "voltageV", "currentA", "dischargeAh")
_EXAMPLES = 12
_WINDOW_RECORDS = 200  # Upper bound of early_cycles.


class ChannelSummary:
    """Weight samples equally across cycles of different lengths."""

    def __init__(self) -> None:
        self.count = 0
        self.total = 0.0
        self.low = float("inf")
        self.high = -float("inf")

    def observe(self, values: np.ndarray) -> None:
        self.count += len(values)
        self.total += float(values.sum())
        self.low = min(self.low, float(values.min()))
        self.high = max(self.high, float(values.max()))

    def export(self) -> dict:
        return {
            "count": self.count,
            "mean": self.total / self.count,
            "min": self.low,
            "max": self.high,
        }


class QualityReport:
    """Count affected cycles once per rule and keep a few examples."""

    def __init__(self) -> None:
        self.cycles = 0
        self.points = 0
        self.temperature_cycles = 0
        self._stats: dict[str, ChannelSummary] = defaultdict(ChannelSummary)
        self._previous: float | None = None
        self._prefix: list[float | None] = []
        self._counts: dict[str, int] = defaultdict(int)
        self._positions: dict[str, list[int]] = defaultdict(list)

    def _flag(self, rule: str) -> None:
        self._counts[rule] += 1
        if len(self._positions[rule]) < _EXAMPLES:
            self._positions[rule].append(self.cycles - 1)

    def observe(
        self,
        number: float | None,
        arrays: dict[str, np.ndarray],
        present: list[str],
    ) -> None:
        """Inspect one aligned cycle in acquisition order."""
        self.cycles += 1
        if self.cycles <= _WINDOW_RECORDS:
            self._prefix.append(number)
        if number is None:
            self._flag("missingNumber")
        elif self._previous is not None and number <= self._previous:
            self._flag("cycleOrder")
        if number is not None:
            self._previous = number

        self.points += len(arrays["timeS"])
        if not present:
            self._flag("empty")
            return
        if any(key not in present for key in _CORE):
            self._flag("missingChannel")
        gaps = False
        for key in present:
            series = arrays[key]
            mask = np.isfinite(series)
            complete = mask.all()
            valid = series if complete else series[mask]
            if not complete and key in _CORE:
                gaps = True
            self._stats[key].observe(valid)
            if key == "timeS" and np.any(valid[1:] < valid[:-1]):
                self._flag("timeOrder")
            if key == "voltageV" and valid.min() <= 0:
                self._flag("nonPositiveVoltage")
            if key == "dischargeAh" and valid.max() <= 0:
                self._flag("noDischarge")
            if key == "temperatureC":
                self.temperature_cycles += 1
        if gaps:
            self._flag("gaps")

    def export(self) -> dict:
        """Keep measured extrema separate from a test chamber setpoint."""
        # Ordinary 0- or 1-based numbering cannot make the EOL cutoff stricter.
        advanced = any(
            value is not None and value > position
            for position, value in enumerate(self._prefix, start=1)
        )
        stats = {key: item.export() for key, item in self._stats.items()}
        return {
            "stats": stats,
            "cycles": self.cycles,
            "numberPrefix": self._prefix if advanced else [],
            "points": self.points,
            "temperatureCycles": self.temperature_cycles,
            "temperatureMin": stats.get("temperatureC", {}).get("min"),
            "temperatureMax": stats.get("temperatureC", {}).get("max"),
            "issues": [
                {
                    "rule": rule,
                    "count": self._counts[rule],
                    "positions": self._positions[rule],
                }
                for rule in sorted(self._counts)
            ],
        }

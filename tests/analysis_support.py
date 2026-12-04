"""Synthetic BatteryLife cells for analysis worker and API tests."""

from __future__ import annotations

import pickle
from pathlib import Path
from typing import Any


def write_battery_cell(
    path: Path, *, cycles: list[dict[str, Any]] | None = None, **metadata: Any
) -> Path:
    """Write a small trusted BatteryLife-shaped pickle for analysis tests."""
    if cycles is None:
        cycles = [example_cycle(1), example_cycle(3)]
    data: dict[str, Any] = {"cycle_data": cycles, **metadata}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(pickle.dumps(data))
    return path


def example_cycle(number: int, *, points: int = 120, sign: float = 1.0) -> dict[str, Any]:
    """Return one plausible charge/discharge cycle with the legacy field names."""
    step = 0.002
    voltages = [3.0 + step * index for index in range(points)]
    if sign < 0:
        voltages = list(reversed(voltages))
    capacity = [0.002 * index for index in range(points)]
    return {
        "cycle_number": number,
        "time_in_s": [60.0 * index for index in range(points)],
        "voltage_in_V": voltages,
        "current_in_A": [sign * 1.0 for _ in range(points)],
        "discharge_capacity_in_Ah": capacity,
        "charge_capacity_in_Ah": capacity,
        "temperature_in_C": [25.0 + 0.01 * index for index in range(points)],
    }

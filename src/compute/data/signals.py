"""Numeric BatteryLife channels used by the reader and portable models."""

import math

import numpy as np

CHANNELS = {
    "timeS": "time_in_s",
    "voltageV": "voltage_in_V",
    "currentA": "current_in_A",
    "chargeAh": "charge_capacity_in_Ah",
    "dischargeAh": "discharge_capacity_in_Ah",
    "temperatureC": "temperature_in_C",
}


def number(value: object) -> float | None:
    """Return a finite recorded quantity, leaving missing values absent."""
    if type(value) in (int, float) and math.isfinite(value):
        return float(value)
    return None


def cycle_columns(cycle: dict) -> dict[str, np.ndarray]:
    """Align by sample offset without interpolating or dropping rows."""
    arrays = {}
    for name, field in CHANNELS.items():
        values = cycle.get(field)
        if not isinstance(values, (tuple, list)):
            values = []
        array = np.asarray(values, dtype=np.float64)
        if array.ndim != 1:
            raise ValueError("Expected a single channel")
        array[~np.isfinite(array)] = np.nan
        arrays[name] = array
    count = max(map(len, arrays.values()))
    for name, array in arrays.items():
        if len(array) < count:
            aligned = np.full(count, np.nan)
            aligned[: len(array)] = array
            arrays[name] = aligned
    return arrays

"""Fixed-window BatteryLife inputs shared by training and CPU inference."""

import numpy as np

from batteryland_compute.data.signals import cycle_columns, number


class MissingSegment(ValueError):
    """Report acquisition position and phase, never untrusted signal data."""

    def __init__(self, cycle: int, phase: str):
        super().__init__(f"Incomplete {phase} at cycle {cycle}")
        self.cycle = cycle
        self.phase = phase


def _cycle_features(
    cycle: dict, index: int, nominal: float, grid: np.ndarray
) -> np.ndarray:
    """Resample the two polarities separately, preserving acquisition order."""
    values = cycle_columns(cycle)
    v = values["voltageV"]
    c_rate = values["currentA"] / nominal
    voltage_ok = np.isfinite(v) & (v > 0)
    phases = []
    for signal, sign in (("chargeAh", 1), ("dischargeAh", -1)):
        capacity = values[signal] / nominal
        keep = (
            voltage_ok
            & (sign * c_rate >= 0.01)
            & (capacity >= 0)
            & np.isfinite(c_rate)
            & np.isfinite(capacity)
        )
        count = np.count_nonzero(keep)
        if count < 2:
            raise MissingSegment(index, signal)
        offsets = np.linspace(0, 1, count)
        phases.append(
            np.stack(
                [
                    np.interp(grid, offsets, x[keep])
                    for x in (v, c_rate, capacity)
                ]
            )
        )
    features = np.concatenate(phases, axis=1)
    features[0] /= features[0].max()
    return features


def features(cell: dict, cycles: int, points: int) -> np.ndarray:
    """Return [cycles, V/I/Q, points], never read later samples or labels."""
    nominal = number(cell.get("nominal_capacity_in_Ah"))
    if nominal is None or nominal <= 0:
        raise ValueError("Expected positive nominal capacity")
    records = cell["cycle_data"]
    if len(records) < cycles:
        raise ValueError("Too few cycle records")
    grid = np.linspace(0, 1, points // 2)
    result = np.empty((cycles, 3, points), dtype="<f4")
    for i in range(cycles):
        result[i] = _cycle_features(records[i], i + 1, nominal, grid)
    if not np.isfinite(result).all():
        raise ValueError("Non-finite features")
    return result


def feature_record(cell: dict, cycles: int, points: int) -> bytes:
    """Prefix the tensor with first, last and highest original cycle numbers."""
    indices = [
        number(row.get("cycle_number")) for row in cell["cycle_data"][:cycles]
    ]
    highest = max((i for i in indices if i is not None), default=None)
    header = np.array([indices[0], indices[-1], highest], dtype="<f8")
    return header.tobytes() + features(cell, cycles, points).tobytes()

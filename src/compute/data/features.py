"""Read the same curve tensors as the DeepPlatform VIQ data factory."""

import numpy as np
from components.datafactory.curves import charge_discharge_curves

from .signals import number


def feature_record(cell: dict, name: str, cycles: int, points: int) -> bytes:
    """Prefix the tensor with first, last and highest original cycle numbers."""
    indices = [
        number(row.get("cycle_number")) for row in cell["cycle_data"][:cycles]
    ]
    highest = max((i for i in indices if i is not None), default=None)
    header = np.array([indices[0], indices[-1], highest], dtype="<f8")
    values = charge_discharge_curves(name, cell, cycles, cycles, points)
    return header.tobytes() + values.astype("<f4").tobytes()

"""Pure BatteryLife summary computations shared by the legacy pages and the worker.

The functions here only transform trusted in-memory cell data. They never touch
the database or the HTTP layer, so the standalone worker and the API process can
exercise exactly the same implementation.
"""

from __future__ import annotations

import math

from batteryland.datasets.batteries import contract
from batteryland.datasets.batteries.reading import cell_io, normalize, trajectory

META_FIELDS = (
    "form_factor",
    "anode_material",
    "cathode_material",
    "electrolyte_material",
    "nominal_capacity_in_Ah",
    "charge_protocol",
    "discharge_protocol",
    "SOC_interval",
    "max_voltage_limit_in_V",
    "min_voltage_limit_in_V",
)
CYCLE_FIELDS = (
    "time_in_s",
    "voltage_in_V",
    "current_in_A",
    "charge_capacity_in_Ah",
    "discharge_capacity_in_Ah",
    "temperature_in_C",
)


def cycle_features(fields):
    measures = {
        key: normalize.finite_extrema(fields.get(key))
        for key in (
            "voltage_in_V",
            "current_in_A",
            "temperature_in_C",
            "discharge_capacity_in_Ah",
            "charge_capacity_in_Ah",
        )
    }
    voltage, current = measures["voltage_in_V"], measures["current_in_A"]
    temperature = measures["temperature_in_C"]
    discharge, charge = measures["discharge_capacity_in_Ah"], measures["charge_capacity_in_Ah"]
    return {
        "basis": "all_original_samples",
        "voltage_valid_points": voltage["count"],
        "voltage_min_V": voltage["min"],
        "voltage_max_V": voltage["max"],
        "voltage_span_V": voltage["max"] - voltage["min"] if voltage["count"] >= 2 else None,
        "current_valid_points": current["count"],
        "current_abs_peak_A": max(abs(current["min"]), abs(current["max"]))
        if current["count"]
        else None,
        "temperature_valid_points": temperature["count"],
        "temperature_min_C": temperature["min"],
        "temperature_max_C": temperature["max"],
        "temperature_span_C": temperature["max"] - temperature["min"]
        if temperature["count"] >= 2
        else None,
        "discharge_capacity_valid_points": discharge["count"],
        "max_discharge_capacity_Ah": discharge["max"],
        "charge_capacity_valid_points": charge["count"],
        "max_charge_capacity_Ah": charge["max"],
    }


def cycle_rows(cycle_data: list) -> list[list]:
    """Return [number, max discharge Ah, max charge Ah] for each cycle."""
    rows = []
    for index, cycle in enumerate(cycle_data):
        number = normalize.finite_number(cycle.get("cycle_number"))
        rows.append(
            [
                int(number) if number is not None else index + 1,
                normalize.max_finite(cycle.get("discharge_capacity_in_Ah")),
                normalize.max_finite(cycle.get("charge_capacity_in_Ah")),
            ]
        )
    return rows


def cell_summary(data: dict, source: str, name: str, label) -> dict:
    """Build the summary the legacy /api/summary route returns."""
    cycles = cycle_rows(cell_io.require_cycle_data(data))
    first_discharge = next((row[1] for row in cycles if row[1] is not None and row[1] > 0), None)
    nominal = normalize.finite_number(data.get("nominal_capacity_in_Ah"))
    soc = data.get("SOC_interval")
    soc_width = None
    if isinstance(soc, (list, tuple)) and len(soc) >= 2:
        start, stop = normalize.finite_number(soc[0]), normalize.finite_number(soc[1])
        if start is not None and stop is not None and stop > start:
            soc_width = stop - start
    nominal_window = nominal * soc_width if nominal is not None and soc_width is not None else None
    return {
        "source": source,
        "name": name,
        "label": normalize.finite_number(label),
        "cycle_count": len(cycles),
        "cycles": cycles,
        "first_discharge_ah": first_discharge,
        "nominal_window_ah": nominal_window,
        "metadata": {field: normalize.json_value(data.get(field)) for field in META_FIELDS},
    }


def cycle_sample(cycle: dict, index: int, max_points: int = contract.MAX_SAMPLE_POINTS) -> dict:
    """Return one cycle with a uniform sample capped near ``max_points``."""
    fields = {name: cycle.get(name) for name in CYCLE_FIELDS}
    features = cycle_features(fields)
    point_count = max((len(v) for v in fields.values() if hasattr(v, "__len__")), default=0)
    if point_count == 0:
        return {
            "index": index,
            "number": normalize.json_value(cycle.get("cycle_number", index + 1)),
            "point_count": 0,
            "sample_indices": [],
            "duration_min": None,
            "points": [],
            "time_unit": "sample",
            "features": features,
        }

    # Uniform sampling keeps the browser responsive on unusually long cycles.
    step = max(1, math.ceil(point_count / max(1, max_points)))
    selected = list(range(0, point_count, step))
    if selected[-1] != point_count - 1:
        selected.append(point_count - 1)
    times = fields["time_in_s"]
    valid_time = times is not None and len(times) == point_count
    first_time = normalize.finite_number(times[0]) if valid_time else None
    last_time = normalize.finite_number(times[-1]) if valid_time else None
    duration_min = (
        (last_time - first_time) / 60
        if first_time is not None and last_time is not None and last_time >= first_time
        else None
    )
    points = []
    for i in selected:
        t = normalize.finite_number(times[i]) if valid_time else None
        x = ((t - first_time) / 60 if t is not None else None) if first_time is not None else i
        row = [x]
        for name in CYCLE_FIELDS[1:]:
            values = fields[name]
            row.append(
                normalize.finite_number(values[i])
                if values is not None and i < len(values)
                else None
            )
        points.append(row)
    return {
        "index": index,
        "number": normalize.json_value(cycle.get("cycle_number", index + 1)),
        "point_count": point_count,
        "sample_indices": selected,
        "duration_min": duration_min,
        "time_unit": "min" if first_time is not None else "sample",
        "points": points,
        "features": features,
    }


def analysis_payload(data: dict, source: str, name: str, label) -> dict:
    """Compute everything the platform stores for one analyzed cell."""
    summary = cell_summary(data, source, name, label)
    return {
        "status": "ready",
        "cycles": {
            "number": [row[0] for row in summary["cycles"]],
            "discharge_ah": [row[1] for row in summary["cycles"]],
            "charge_ah": [row[2] for row in summary["cycles"]],
        },
        "trajectory": trajectory.trajectory_arrays(summary),
        "first_discharge_ah": summary["first_discharge_ah"],
        "nominal_window_ah": summary["nominal_window_ah"],
        "cycle_count": summary["cycle_count"],
        "metadata": {field: normalize.metadata_value(data.get(field)) for field in META_FIELDS},
    }

"""First-window integrity audit and its per-source summary."""

from __future__ import annotations

import math
from collections import defaultdict
from typing import Any

import numpy as np

WINDOW = 100
FIELDS = (
    "time_in_s",
    "voltage_in_V",
    "current_in_A",
    "discharge_capacity_in_Ah",
    "charge_capacity_in_Ah",
    "temperature_in_C",
)
CORE = ("voltage_in_V", "current_in_A", "discharge_capacity_in_Ah")
FIELD_LABELS = {
    "time_in_s": "时间",
    "voltage_in_V": "电压",
    "current_in_A": "电流",
    "discharge_capacity_in_Ah": "放电容量",
    "charge_capacity_in_Ah": "充电容量",
    "temperature_in_C": "温度",
}


def cycle_number(value):
    try:
        number = float(value)
    except TypeError, ValueError:
        return None
    return int(number) if math.isfinite(number) and number.is_integer() else None


def scalar_finite(value) -> bool:
    if isinstance(value, (bool, complex)):
        return False
    try:
        return math.isfinite(float(value))
    except TypeError, ValueError, OverflowError:
        return False


def series_info(value) -> dict[str, Any]:
    """Port of the legacy per-field series shape summary."""
    if value is None:
        return {"state": "absent", "length": 0, "finite": 0}
    if isinstance(value, (str, bytes, dict)):
        return {"state": "invalid_shape", "length": 0, "finite": 0}
    try:
        array = np.asarray(value)
    except TypeError, ValueError:
        return {"state": "invalid_shape", "length": 0, "finite": 0}
    if array.ndim != 1:
        return {"state": "invalid_shape", "length": 0, "finite": 0}
    length = len(array)
    if not length:
        return {"state": "empty", "length": 0, "finite": 0}
    if array.dtype.kind in "iuf":
        finite = int(np.count_nonzero(np.isfinite(array)))
    elif array.dtype.kind == "b":
        finite = 0
    else:
        finite = sum(scalar_finite(item) for item in array)
    return {"state": "present", "length": length, "finite": finite}


def empty_field_totals() -> dict[str, dict[str, int]]:
    return {
        field: {
            "absent": 0,
            "empty": 0,
            "invalid_shape": 0,
            "with_finite_values": 0,
            "all_values_finite": 0,
            "different_length_from_time": 0,
        }
        for field in FIELDS
    }


def integrity_audit(data: Any, window: int = WINDOW) -> dict[str, Any]:
    """Port of the legacy first-100-record integrity check."""
    cycles = data.get("cycle_data") if isinstance(data, dict) else None
    if not isinstance(cycles, list):
        raise ValueError("Expected dictionary with cycle_data list")
    selected = cycles[:window]
    numbers = [
        cycle_number(cycle.get("cycle_number")) if isinstance(cycle, dict) else None
        for cycle in selected
    ]
    adjacent_missing = sum(
        max(0, right - left - 1)
        for left, right in zip(numbers, numbers[1:], strict=False)
        if left is not None and right is not None
    )
    first_contiguous = 0
    for position, number in enumerate(numbers):
        previous = numbers[position - 1] if position else None
        if number is None or (position and (previous is None or number != previous + 1)):
            break
        first_contiguous += 1

    field_totals = empty_field_totals()
    core_with_finite = core_equal_length = core_equal_time = 0
    examples: dict[str, list[Any]] = {
        "number_gap": [],
        "core_missing_or_empty": [],
        "core_length_mismatch": [],
    }
    for record_index, cycle in enumerate(selected):
        if not isinstance(cycle, dict):
            raise ValueError(f"cycle_data[{record_index}] is not a dictionary")
        number = numbers[record_index]
        display_number = number if number is not None else f"位置 {record_index + 1}"
        previous = numbers[record_index - 1] if record_index else None
        if previous is not None and number is not None:
            if number != previous + 1 and len(examples["number_gap"]) < 3:
                examples["number_gap"].append([previous, number])
        details = {field: series_info(cycle.get(field)) for field in FIELDS}
        time_info = details["time_in_s"]
        for field, info in details.items():
            totals = field_totals[field]
            if info["state"] != "present":
                totals[info["state"]] += 1
            if info["finite"] > 0:
                totals["with_finite_values"] += 1
            if info["length"] > 0 and info["finite"] == info["length"]:
                totals["all_values_finite"] += 1
            if (
                field != "time_in_s"
                and info["length"] > 0
                and time_info["length"] > 0
                and info["length"] != time_info["length"]
            ):
                totals["different_length_from_time"] += 1

        core = [details[field] for field in CORE]
        has_core = all(info["finite"] >= 2 for info in core)
        equal_core = has_core and len({info["length"] for info in core}) == 1
        equal_time = (
            equal_core and time_info["length"] == core[0]["length"] and time_info["finite"] >= 2
        )
        core_with_finite += has_core
        core_equal_length += equal_core
        core_equal_time += equal_time
        if not has_core and len(examples["core_missing_or_empty"]) < 3:
            examples["core_missing_or_empty"].append(display_number)
        if has_core and not equal_core and len(examples["core_length_mismatch"]) < 3:
            examples["core_length_mismatch"].append(display_number)

    return {
        "cycle_count": len(cycles),
        "inspected_records": len(selected),
        "first_number": numbers[0] if numbers else None,
        "last_inspected_number": numbers[-1] if numbers else None,
        "invalid_numbers_in_window": sum(number is None for number in numbers),
        "missing_numbers_between_adjacent_records": adjacent_missing,
        "contiguous_records_from_first": first_contiguous,
        "starts_at_one": bool(numbers) and numbers[0] == 1,
        "first_window_is_1_to_n": len(selected) == window and numbers == list(range(1, window + 1)),
        "field_totals": field_totals,
        "core_with_finite_records": core_with_finite,
        "core_equal_length_records": core_equal_length,
        "core_equal_time_records": core_equal_time,
        "examples": examples,
    }


def integrity_issue_count(integrity: dict[str, Any]) -> int:
    """Count window problems represented by the per-cell integrity record."""
    inspected = int(integrity.get("inspected_records") or 0)
    equal_core = int(integrity.get("core_equal_length_records") or 0)
    return (
        int(integrity.get("invalid_numbers_in_window") or 0)
        + int(integrity.get("missing_numbers_between_adjacent_records") or 0)
        + max(0, inspected - equal_core)
    )


def summarize_integrity(cells: list[dict[str, Any]], window: int = WINDOW) -> dict[str, Any]:
    """Port of the legacy per-source first-window summary."""
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for cell in cells:
        grouped[cell["source"]].append(cell)
    sources: list[dict[str, Any]] = []
    for source, group in sorted(grouped.items()):
        enough = [cell for cell in group if cell["cycle_count"] >= window]
        sources.append(
            {
                "source": source,
                "cells": len(group),
                "at_least_window": len(enough),
                "window_from_cycle_one": sum(cell["first_window_is_1_to_n"] for cell in enough),
                "window_with_core_finite": sum(
                    cell["core_with_finite_records"] == window for cell in enough
                ),
                "window_with_core_equal_length": sum(
                    cell["core_equal_length_records"] == window for cell in enough
                ),
                "cells_with_gap_in_window": sum(
                    cell["missing_numbers_between_adjacent_records"] > 0 for cell in group
                ),
                "cells_with_missing_temperature": sum(
                    cell["field_totals"]["temperature_in_C"]["with_finite_values"]
                    < cell["inspected_records"]
                    for cell in group
                ),
            }
        )
    field_totals = empty_field_totals()
    for cell in cells:
        for field in FIELDS:
            for metric in field_totals[field]:
                field_totals[field][metric] += cell["field_totals"][field][metric]
    return {
        "unique_cells": len(cells),
        "at_least_window": sum(row["at_least_window"] for row in sources),
        "window_from_cycle_one": sum(row["window_from_cycle_one"] for row in sources),
        "window_with_core_finite": sum(row["window_with_core_finite"] for row in sources),
        "window_with_core_equal_length": sum(
            row["window_with_core_equal_length"] for row in sources
        ),
        "inspected_records": sum(cell["inspected_records"] for cell in cells),
        "cells_with_gap_in_window": sum(row["cells_with_gap_in_window"] for row in sources),
        "sources": sources,
        "fields": field_totals,
    }

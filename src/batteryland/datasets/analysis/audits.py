"""Classification, quality and integrity checks for the battery analysis views.

This module reproduces the retired catalog wording and decisions so the
platform analysis rows can feed the same overview, quality, integrity and
delivery-manifest views.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import math
from collections import defaultdict
from typing import Any

import numpy as np

FLAG_LABELS = {
    "label_missing": "无数值寿命标签",
    "label_invalid_number": "寿命标签不是正整数",
    "label_outside_detailed_cycles": "标签编号超出详细曲线最大 Cycle",
    "cell_soc_interval_invalid": "电池 SOC 区间格式或数值待核对",
    "charge_protocol_missing": "充电协议为空",
    "discharge_protocol_missing": "放电协议为空",
    "charge_protocol_invalid_shape": "充电协议结构待核对",
    "discharge_protocol_invalid_shape": "放电协议结构待核对",
    "charge_protocol_stage_without_numeric_control": "充电阶段没有数值控制项",
    "discharge_protocol_stage_without_numeric_control": "放电阶段没有数值控制项",
    "charge_protocol_soc_outside_0_1": "充电阶段 SOC 数值超出 0–1",
    "discharge_protocol_soc_outside_0_1": "放电阶段 SOC 数值超出 0–1",
}

FORM_FACTOR = {
    "cylindrical_18650": "圆柱 18650",
    "502030-size Li-polymer": "502030 型锂聚合物",
    "pouch": "软包",
    "Prismatic": "方形",
    "prismatic": "方形",
}
CATHODE = {
    "NMC": "NMC / NCM",
    "NMC111": "NMC / NCM",
    "Li0.84(Ni0.83Co0.11Mn 0.07)O2 (NCM)": "NMC / NCM",
    "LiNi0.5Mn0.3Co0.2O2": "NMC / NCM",
    "LiNi0.5Co0.2Mn0.3O2": "NMC / NCM",
    "LiFePO4": "LFP",
    "LFP": "LFP",
    "NCA": "NCA",
    "Li0.86Ni0.86Co0.11Al0.03 O2 (NCA)": "NCA",
    "LiNi0.8Co0.15Al0.05O2": "NCA",
    "LiCoO2": "LCO",
    "LiCoO2+LiNi0.4Co0.4Mn0.2O2": "LCO + NMC 混合",
    "42 wt.% Li(NiCoMn)O2 blended with 58 wt.% Li(NiCoAl)O2 (NCM+NCA)": "NMC + NCA 混合",
}
ANODE = {
    "graphite": "石墨",
    "Graphite": "石墨",
    "Graphite/Si": "石墨 / 硅",
}
PROTOCOL_CONTROL_FIELDS = {
    "rate_in_C": "倍率",
    "current_in_A": "电流",
    "voltage_in_V": "电压",
    "power_in_W": "功率",
}
CONTROL_FIELDS = PROTOCOL_CONTROL_FIELDS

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
CSV_COLUMNS = (
    "source",
    "name",
    "label_value",
    "label_file",
    "cycle_count",
    "first_record_cycle",
    "min_cycle",
    "max_cycle",
    "label_beyond_detail",
    "nominal_capacity_ah",
    "cathode_raw",
    "anode_raw",
    "form_factor_raw",
    "soc_interval",
    "charge_stage_count",
    "charge_numeric_controls",
    "discharge_stage_count",
    "discharge_numeric_controls",
    "quality_flags",
    "inspected_records",
    "first_window_is_1_to_100",
    "number_gaps_in_first_100",
    "core_with_finite_records",
    "core_equal_length_records",
    "temperature_absent_records",
    "temperature_no_finite_records",
    "size_bytes",
    "mtime_ns",
    "inventory_fingerprint",
    "index_completed_at",
)


def finite_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def cycle_number(value):
    try:
        number = float(value)
    except TypeError, ValueError:
        return None
    return int(number) if math.isfinite(number) and number.is_integer() else None


def category(raw, mapping: dict[str, str]) -> str:
    if raw is None:
        return "未知"
    return mapping.get(str(raw).strip(), "未分类")


def capacity_band(value) -> str:
    """Group the recorded nominal capacity in Ah without changing its raw value."""
    if value is None or value == "":
        return "未提供"
    try:
        capacity = float(value) if not isinstance(value, bool) else math.nan
    except TypeError, ValueError:
        return "其他/待核对"
    if not math.isfinite(capacity) or capacity <= 0:
        return "其他/待核对"
    if capacity < 0.5:
        return "<0.5 Ah"
    if capacity < 1.5:
        return "0.5～<1.5 Ah"
    if capacity < 3:
        return "1.5～<3 Ah"
    if capacity < 10:
        return "3～<10 Ah"
    return "≥10 Ah"


def protocol_categories(value) -> tuple[str, str]:
    """Return a stage-count label and numeric control category for one protocol."""
    if value is None or value == []:
        return "未提供", "未提供"
    if not isinstance(value, list) or any(not isinstance(stage, dict) for stage in value):
        return "其他/待核对", "其他/待核对"
    controls = {
        label
        for stage in value
        for field, label in PROTOCOL_CONTROL_FIELDS.items()
        if finite_number(stage.get(field))
    }
    if len(controls) > 1:
        control_kind = "混合控制"
    elif controls:
        control_kind = next(iter(controls))
    else:
        control_kind = "未识别数值控制"
    return f"{len(value)} 阶段", control_kind


def soc_interval_group(value) -> str:
    """Classify a cell-level SOC interval; ambiguous percentage notation stays unverified."""
    if value is None or value == []:
        return "未提供"
    if (
        not isinstance(value, list)
        or len(value) != 2
        or not all(finite_number(item) for item in value)
    ):
        return "其他/待核对"
    low, high = value
    if 0 <= low < high <= 1:
        if math.isclose(low, 0, abs_tol=1e-8) and math.isclose(high, 1, abs_tol=1e-8):
            return "0～100%"
        if math.isclose(low, 0.2, abs_tol=1e-8) and math.isclose(high, 0.8, abs_tol=1e-8):
            return "20～80%"
        return "其他固定区间"
    if 0 <= low < high <= 100 and float(low).is_integer() and float(high).is_integer():
        return "百分制待核对"
    return "其他/待核对"


def categories(metadata: dict[str, Any]) -> dict[str, str]:
    """Return the legacy display categories used by overview filters and the table."""
    charge_stage, charge_control = protocol_categories(metadata.get("charge_protocol"))
    discharge_stage, discharge_control = protocol_categories(metadata.get("discharge_protocol"))
    return {
        "form_factor": category(metadata.get("form_factor"), FORM_FACTOR),
        "cathode": category(metadata.get("cathode_material"), CATHODE),
        "anode": category(metadata.get("anode_material"), ANODE),
        "capacity_band": capacity_band(metadata.get("nominal_capacity_in_Ah")),
        "charge_protocol": charge_stage,
        "charge_control_kind": charge_control,
        "discharge_protocol": discharge_stage,
        "discharge_control_kind": discharge_control,
        "soc": soc_interval_group(metadata.get("SOC_interval")),
    }


def single_stage_rate(protocol) -> float | None:
    """Return the single-stage C-rate when the protocol has exactly one positive stage."""
    if not isinstance(protocol, list) or len(protocol) != 1:
        return None
    stage = protocol[0]
    if not isinstance(stage, dict):
        return None
    rate = stage.get("rate_in_C")
    if (
        isinstance(rate, (int, float))
        and not isinstance(rate, bool)
        and math.isfinite(rate)
        and rate > 0
    ):
        return float(rate)
    return None


def valid_discharge_points(cycles: dict[str, Any]) -> int:
    """Count cycles with a finite, positive stored discharge capacity."""
    values = cycles.get("discharge_ah") if isinstance(cycles, dict) else None
    if not isinstance(values, list):
        return 0
    return sum(
        1
        for value in values
        if isinstance(value, (int, float))
        and not isinstance(value, bool)
        and math.isfinite(value)
        and value > 0
    )


def inspect_protocol(value, direction: str, flags: list[str]) -> dict[str, Any]:
    """Port of the legacy per-direction protocol inspection."""
    result: dict[str, Any] = {
        "stage_count": 0,
        "stages_with_numeric_control": 0,
        "control_kinds": [],
        "stages_without_numeric_control": [],
        "soc_outside_0_1": [],
    }
    if value is None or value == []:
        flags.append(f"{direction}_protocol_missing")
        return result
    if not isinstance(value, list) or any(not isinstance(stage, dict) for stage in value):
        flags.append(f"{direction}_protocol_invalid_shape")
        return result

    result["stage_count"] = len(value)
    controls = set()
    for index, stage in enumerate(value):
        stage_controls = {field for field in CONTROL_FIELDS if finite_number(stage.get(field))}
        controls.update(stage_controls)
        if stage_controls:
            result["stages_with_numeric_control"] += 1
        else:
            result["stages_without_numeric_control"].append(index)
        for field in ("start_soc", "end_soc"):
            soc = stage.get(field)
            if finite_number(soc) and not 0 <= soc <= 1:
                result["soc_outside_0_1"].append(
                    {"stage_index": index, "field": field, "value": soc}
                )
    result["control_kinds"] = sorted(controls)
    if result["stages_without_numeric_control"]:
        flags.append(f"{direction}_protocol_stage_without_numeric_control")
    if result["soc_outside_0_1"]:
        flags.append(f"{direction}_protocol_soc_outside_0_1")
    return result


def quality_audit(metadata: dict[str, Any], label, max_cycle) -> tuple[list[str], dict[str, Any]]:
    """Return the legacy quality flags and protocol details for one cell."""
    flags: list[str] = []
    if label is None:
        flags.append("label_missing")
    elif label <= 0 or not float(label).is_integer():
        flags.append("label_invalid_number")
    if label is not None and max_cycle is not None and label > max_cycle:
        flags.append("label_outside_detailed_cycles")

    interval = metadata.get("SOC_interval")
    if (
        not isinstance(interval, list)
        or len(interval) != 2
        or not all(finite_number(value) for value in interval)
        or not (0 <= interval[0] < interval[1] <= 1)
    ):
        flags.append("cell_soc_interval_invalid")

    protocol = {
        "charge": inspect_protocol(metadata.get("charge_protocol"), "charge", flags),
        "discharge": inspect_protocol(metadata.get("discharge_protocol"), "discharge", flags),
    }
    return flags, protocol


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


def cell_audit(data: Any, label, metadata: dict[str, Any], max_cycle=None) -> dict[str, Any]:
    """Compute everything the worker stores under analysis details."""
    if max_cycle is None:
        numbers = [
            cycle_number(cycle.get("cycle_number"))
            for cycle in data.get("cycle_data", [])
            if isinstance(cycle, dict)
        ]
        valid = [number for number in numbers if number is not None]
        max_cycle = max(valid) if valid else None
    flags, protocol = quality_audit(metadata, label, max_cycle)
    return {
        "protocol": protocol,
        "flags": flags,
        "integrity": integrity_audit(data),
    }


def protocol_review(flags: list[str]) -> bool:
    return any(
        flag.startswith(("charge_protocol_", "discharge_protocol_", "cell_soc_interval_"))
        for flag in flags
    )


def inventory_fingerprint(cells: list[dict[str, Any]]) -> str:
    digest = hashlib.sha256()
    for cell in sorted(cells, key=lambda item: (item["source"], item["name"])):
        digest.update(
            f"{cell['source']}\0{cell['name']}\0{cell.get('content_sha256', '')}\n".encode()
        )
    return digest.hexdigest()


def manifest_document(
    cells: list[dict[str, Any]],
    *,
    generated_at: str,
    dataset_root: str,
    inventory_fingerprint_value: str,
    index_completed_at: str,
) -> dict[str, Any]:
    """Build the legacy JSON manifest structure from unique manifest cells."""
    ordered = sorted(cells, key=lambda item: (item["source"], item["name"]))
    grouped: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for cell in ordered:
        grouped[cell["source"]].append(cell)
    source_rows: list[dict[str, Any]] = [
        {
            "source": source,
            "cells": len(group),
            "with_label": sum(cell["label_value"] is not None for cell in group),
            "at_least_100_records": sum(cell["inspected_records"] == 100 for cell in group),
            "numbered_1_to_100": sum(cell["first_window_is_1_to_100"] for cell in group),
            "label_beyond_detail": sum(cell["label_beyond_detail"] for cell in group),
            "with_quality_flags": sum(bool(cell["quality_flags"]) for cell in group),
        }
        for source, group in sorted(grouped.items())
    ]
    summary = {
        "unique_cells": len(ordered),
        "with_label": sum(row["with_label"] for row in source_rows),
        "at_least_100_records": sum(row["at_least_100_records"] for row in source_rows),
        "numbered_1_to_100": sum(row["numbered_1_to_100"] for row in source_rows),
        "label_beyond_detail": sum(row["label_beyond_detail"] for row in source_rows),
        "with_quality_flags": sum(row["with_quality_flags"] for row in source_rows),
        "sources": source_rows,
    }
    return {
        "schema_version": 1,
        "purpose": "descriptive_inventory_only",
        "generated_at": generated_at,
        "dataset_root": dataset_root,
        "inventory_fingerprint": inventory_fingerprint_value,
        "index_completed_at": index_completed_at,
        "quality_audit_generated_at": generated_at,
        "early_cycle_audit_generated_at": generated_at,
        "window_records": 100,
        "summary": summary,
        "cells": ordered,
    }


def csv_safe(value):
    if value is None:
        return ""
    if isinstance(value, (list, dict)):
        value = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    elif isinstance(value, bool):
        value = "是" if value else "否"
    else:
        value = str(value)
    return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) else value


def render_manifest_csv(document: dict[str, Any]) -> str:
    """Render the legacy CSV with its BOM, CRLF rows and column order."""
    stream = io.StringIO(newline="")
    writer = csv.writer(stream, lineterminator="\r\n")
    writer.writerow(CSV_COLUMNS)
    for cell in document["cells"]:
        writer.writerow(
            [
                csv_safe(
                    cell.get(column)
                    if column not in {"inventory_fingerprint", "index_completed_at"}
                    else document[column]
                )
                for column in CSV_COLUMNS
            ]
        )
    return "\ufeff" + stream.getvalue()

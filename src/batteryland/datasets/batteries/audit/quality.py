"""Quality flags for one analyzed cell: labels, SOC interval and protocols."""

from __future__ import annotations

import math
from typing import Any

from batteryland.datasets.batteries.audit.classification import (
    PROTOCOL_CONTROL_FIELDS,
    finite_number,
)
from batteryland.datasets.batteries.audit.integrity import cycle_number, integrity_audit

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
CONTROL_FIELDS = PROTOCOL_CONTROL_FIELDS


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

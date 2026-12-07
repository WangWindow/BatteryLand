"""Display categories derived from the legacy metadata vocabulary."""

from __future__ import annotations

import math
from typing import Any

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


def finite_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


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

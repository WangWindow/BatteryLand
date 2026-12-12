"""Classification, quality and integrity checks keep the documented legacy labels."""

import csv
import io

from batteryland.datasets.batteries.audit import classification, integrity, manifest, quality


def metadata(**overrides):
    base = {
        "SOC_interval": [0.2, 0.8],
        "charge_protocol": [{"rate_in_C": 1.0, "start_soc": 0.2, "end_soc": 0.8}],
        "discharge_protocol": [{"current_in_A": 2.0}],
        "nominal_capacity_in_Ah": 2.0,
        "cathode_material": "NMC111",
        "anode_material": "graphite",
        "form_factor": "pouch",
    }
    base.update(overrides)
    return base


def test_categories_use_the_legacy_display_labels() -> None:
    values = metadata()
    assert classification.categories(values) == {
        "form_factor": "软包",
        "cathode": "NMC / NCM",
        "anode": "石墨",
        "capacity_band": "1.5～<3 Ah",
        "charge_protocol": "1 阶段",
        "charge_control_kind": "倍率",
        "discharge_protocol": "1 阶段",
        "discharge_control_kind": "电流",
        "soc": "20～80%",
    }
    assert classification.category(None, classification.CATHODE) == "未知"
    assert classification.category("unknown chemistry", classification.CATHODE) == "未分类"
    assert classification.capacity_band(None) == "未提供"
    assert classification.capacity_band("") == "未提供"
    for value in (0, -1, True, "bad"):
        assert classification.capacity_band(value) == "其他/待核对"
    for value, expected in (
        (0.4, "<0.5 Ah"),
        (0.5, "0.5～<1.5 Ah"),
        (1.5, "1.5～<3 Ah"),
        (3, "3～<10 Ah"),
        (9.99, "3～<10 Ah"),
        (10, "≥10 Ah"),
        ("2.5", "1.5～<3 Ah"),
    ):
        assert classification.capacity_band(value) == expected
    for value, expected in (
        (None, ("未提供", "未提供")),
        ([], ("未提供", "未提供")),
        ("bad", ("其他/待核对", "其他/待核对")),
        ([{}], ("1 阶段", "未识别数值控制")),
        ([{"rate_in_C": 1}], ("1 阶段", "倍率")),
        ([{"rate_in_C": 1, "current_in_A": 2}], ("1 阶段", "混合控制")),
        ([{"current_in_A": 2}, {"voltage_in_V": 3}], ("2 阶段", "混合控制")),
        ([{"power_in_W": 1}], ("1 阶段", "功率")),
    ):
        assert classification.protocol_categories(value) == expected
    for value, expected in (
        (None, "未提供"),
        ([], "未提供"),
        ("bad", "其他/待核对"),
        ([0, 1], "0～100%"),
        ([0.2, 0.8], "20～80%"),
        ([0.1, 0.9], "其他固定区间"),
        ([20, 80], "百分制待核对"),
        ([0.5, 2], "其他/待核对"),
        ([0.5, 0.5], "其他/待核对"),
    ):
        assert classification.soc_interval_group(value) == expected


def test_quality_flags_are_explicit() -> None:
    base = metadata()
    flags, protocol = quality.quality_audit(base, 25, 30)
    assert flags == []
    assert protocol == {
        "charge": {
            "stage_count": 1,
            "stages_with_numeric_control": 1,
            "control_kinds": ["rate_in_C"],
            "stages_without_numeric_control": [],
            "soc_outside_0_1": [],
        },
        "discharge": {
            "stage_count": 1,
            "stages_with_numeric_control": 1,
            "control_kinds": ["current_in_A"],
            "stages_without_numeric_control": [],
            "soc_outside_0_1": [],
        },
    }

    cases = [
        (base, None, 30, ["label_missing"]),
        (base, 0, 30, ["label_invalid_number"]),
        (base, 25.5, 30, ["label_invalid_number"]),
        (base, 40, 30, ["label_outside_detailed_cycles"]),
        (metadata(SOC_interval=[80, 90]), 25, 30, ["cell_soc_interval_invalid"]),
        (metadata(SOC_interval="bad"), 25, 30, ["cell_soc_interval_invalid"]),
        (metadata(charge_protocol=None), 25, 30, ["charge_protocol_missing"]),
        (metadata(charge_protocol="bad"), 25, 30, ["charge_protocol_invalid_shape"]),
        (
            metadata(charge_protocol=[{}]),
            25,
            30,
            ["charge_protocol_stage_without_numeric_control"],
        ),
        (
            metadata(charge_protocol=[{"start_soc": 2}]),
            25,
            30,
            [
                "charge_protocol_stage_without_numeric_control",
                "charge_protocol_soc_outside_0_1",
            ],
        ),
        (
            metadata(
                charge_protocol=[{"rate_in_C": 1, "current_in_A": 2}],
                discharge_protocol=[{"voltage_in_V": 3.0}],
            ),
            25,
            30,
            [],
        ),
    ]
    for values, label, max_cycle, expected in cases:
        assert quality.quality_audit(values, label, max_cycle)[0] == expected

    _, invalid = quality.quality_audit(metadata(charge_protocol=[{"start_soc": 2}]), 25, 30)
    assert invalid["charge"]["stages_without_numeric_control"] == [0]
    assert invalid["charge"]["soc_outside_0_1"] == [
        {"stage_index": 0, "field": "start_soc", "value": 2}
    ]


def integrity_data() -> dict:
    cycles = []
    for number in range(1, 121):
        cycles.append(
            {
                "cycle_number": number,
                "time_in_s": list(range(60)),
                "voltage_in_V": [3.0] * 60,
                "current_in_A": [1.0] * 60,
                "discharge_capacity_in_Ah": [0.001 * index for index in range(60)],
                "charge_capacity_in_Ah": [0.001 * index for index in range(60)],
                "temperature_in_C": [25.0] * 60,
            }
        )
    cycles[5]["cycle_number"] = 20
    cycles[7]["voltage_in_V"] = None
    cycles[9]["current_in_A"] = [1.0] * 10
    cycles[11].pop("temperature_in_C")
    return {"cycle_data": cycles}


def test_integrity_audit_reports_the_first_window() -> None:
    result = integrity.integrity_audit(integrity_data())
    assert result["cycle_count"] == 120
    assert result["inspected_records"] == 100
    assert result["first_number"] == 1
    assert result["last_inspected_number"] == 100
    assert result["invalid_numbers_in_window"] == 0
    assert result["missing_numbers_between_adjacent_records"] == 14
    assert result["contiguous_records_from_first"] == 5
    assert result["starts_at_one"] is True
    assert result["first_window_is_1_to_n"] is False
    assert result["core_with_finite_records"] == 99
    assert result["core_equal_length_records"] == 98
    assert result["core_equal_time_records"] == 98
    assert result["examples"] == {
        "number_gap": [[5, 20], [20, 7]],
        "core_missing_or_empty": [8],
        "core_length_mismatch": [10],
    }
    assert result["field_totals"]["voltage_in_V"]["absent"] == 1
    assert result["field_totals"]["voltage_in_V"]["with_finite_values"] == 99
    assert result["field_totals"]["current_in_A"]["different_length_from_time"] == 1
    assert result["field_totals"]["temperature_in_C"]["absent"] == 1
    assert result["field_totals"]["temperature_in_C"]["with_finite_values"] == 99
    assert integrity.integrity_issue_count(result) == 16


def test_integrity_summary_reports_per_source_totals() -> None:
    first = {"source": "MICH", **integrity.integrity_audit(integrity_data())}
    second_data = integrity_data()
    second_data["cycle_data"] = second_data["cycle_data"][:40]
    second = {"source": "CALB", **integrity.integrity_audit(second_data)}
    summary = integrity.summarize_integrity([first, second])
    assert summary["unique_cells"] == 2
    assert summary["at_least_window"] == 1
    assert summary["window_from_cycle_one"] == 0
    assert summary["window_with_core_finite"] == 0
    assert summary["window_with_core_equal_length"] == 0
    assert summary["inspected_records"] == 140
    assert summary["cells_with_gap_in_window"] == 2
    assert summary["sources"] == [
        {
            "source": "CALB",
            "cells": 1,
            "at_least_window": 0,
            "window_from_cycle_one": 0,
            "window_with_core_finite": 0,
            "window_with_core_equal_length": 0,
            "cells_with_gap_in_window": 1,
            "cells_with_missing_temperature": 1,
        },
        {
            "source": "MICH",
            "cells": 1,
            "at_least_window": 1,
            "window_from_cycle_one": 0,
            "window_with_core_finite": 0,
            "window_with_core_equal_length": 0,
            "cells_with_gap_in_window": 1,
            "cells_with_missing_temperature": 1,
        },
    ]
    assert summary["fields"]["voltage_in_V"]["absent"] == 2
    assert summary["fields"]["current_in_A"]["different_length_from_time"] == 2
    assert summary["fields"]["temperature_in_C"]["absent"] == 2
    assert summary["fields"]["temperature_in_C"]["with_finite_values"] == 138


def manifest_cell(source: str, name: str, **overrides) -> dict:
    values = {
        "source": source,
        "name": name,
        "label_value": 25,
        "label_file": "MICH_labels.json",
        "cycle_count": 120,
        "first_record_cycle": 1,
        "min_cycle": 1,
        "max_cycle": 120,
        "label_beyond_detail": False,
        "nominal_capacity_ah": 2.0,
        "cathode_raw": "NMC",
        "anode_raw": "graphite",
        "form_factor_raw": "pouch",
        "soc_interval": [0.2, 0.8],
        "charge_stage_count": 1,
        "charge_numeric_controls": ["rate_in_C"],
        "discharge_stage_count": 1,
        "discharge_numeric_controls": ["current_in_A"],
        "quality_flags": [],
        "inspected_records": 100,
        "first_window_is_1_to_100": True,
        "number_gaps_in_first_100": 0,
        "core_with_finite_records": 100,
        "core_equal_length_records": 100,
        "temperature_absent_records": 0,
        "temperature_no_finite_records": 0,
        "size_bytes": 10,
        "mtime_ns": 20,
    }
    values.update(overrides)
    return values


def test_manifest_document_and_csv_keep_the_legacy_shape() -> None:
    cells = [
        manifest_cell("MICH", "a.pkl"),
        manifest_cell(
            "CALB",
            "b.pkl",
            label_value=None,
            inspected_records=40,
            first_window_is_1_to_100=False,
            quality_flags=["label_missing"],
        ),
    ]
    document = manifest.manifest_document(
        cells,
        generated_at="2026-01-01T00:00:00+00:00",
        dataset_root="/data/BatteryLife_Processed",
        inventory_fingerprint_value="deadbeef",
        index_completed_at="2026-01-01T00:00:00+00:00",
    )
    assert document["schema_version"] == 1
    assert document["purpose"] == "descriptive_inventory_only"
    assert document["window_records"] == 100
    assert document["summary"]["unique_cells"] == 2
    assert document["summary"]["with_label"] == 1
    assert document["summary"]["at_least_100_records"] == 1
    assert [cell["name"] for cell in document["cells"]] == ["b.pkl", "a.pkl"]

    csv_text = manifest.render_manifest_csv(document)
    assert csv_text.startswith("\ufeff")
    assert "\r\n" in csv_text
    rows = list(csv.reader(io.StringIO(csv_text.lstrip("\ufeff"))))
    assert rows[0] == list(manifest.CSV_COLUMNS)
    assert len(rows) == 3
    row = dict(zip(rows[0], rows[1], strict=True))
    assert row["inventory_fingerprint"] == "deadbeef"
    assert row["index_completed_at"] == "2026-01-01T00:00:00+00:00"
    assert manifest.csv_safe("=1+1") == "'=1+1"
    assert manifest.csv_safe(True) == "是"


def test_single_stage_rate_and_valid_discharge_points() -> None:
    assert classification.single_stage_rate([{"rate_in_C": 1.5}]) == 1.5
    assert classification.single_stage_rate([{"rate_in_C": 1}, {"rate_in_C": 2}]) is None
    assert classification.single_stage_rate([{"rate_in_C": 0}]) is None
    assert classification.single_stage_rate([{"rate_in_C": -1}]) is None
    assert classification.single_stage_rate([{"rate_in_C": "1"}]) is None
    assert classification.single_stage_rate([{"rate_in_C": True}]) is None
    assert classification.single_stage_rate([{}]) is None
    assert classification.single_stage_rate(None) is None
    assert quality.valid_discharge_points({"discharge_ah": [0, None, 0.5, -1, 2]}) == 2
    assert quality.valid_discharge_points({"discharge_ah": [None, 0, -0.1]}) == 0
    assert quality.valid_discharge_points({}) == 0


def test_cell_audit_combines_protocol_flags_and_integrity() -> None:
    values = metadata(charge_protocol=[{}])
    result = quality.cell_audit(integrity_data(), 25, values, max_cycle=120)
    assert result["flags"] == ["charge_protocol_stage_without_numeric_control"]
    assert result["protocol"]["charge"]["stage_count"] == 1
    assert result["protocol"]["discharge"]["control_kinds"] == ["current_in_A"]
    assert result["integrity"]["inspected_records"] == 100
    assert quality.protocol_review(result["flags"]) is True

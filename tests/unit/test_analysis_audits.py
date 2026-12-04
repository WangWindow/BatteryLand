"""Ported classification, quality and integrity logic matches the legacy producers."""

import csv
import io
import json

from batteryland.data_layer.legacy import catalog_service
from batteryland.data_layer.legacy.scripts import audit_data_quality, audit_early_cycles
from batteryland.datasets.analysis import audits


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


def test_categories_match_legacy_display_labels() -> None:
    values = metadata()
    assert audits.categories(values) == {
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
    assert audits.category(None, audits.CATHODE) == "未知"
    assert audits.category("unknown chemistry", audits.CATHODE) == "未分类"
    for value in (None, "", 0, 0.4, 0.5, 1.5, 3, 9.99, 10, "bad", True):
        assert audits.capacity_band(value) == catalog_service.capacity_band(value)
    for value in (None, [], "bad", [{}], [{"rate_in_C": 1}], [{"rate_in_C": 1, "current_in_A": 2}]):
        assert audits.protocol_categories(value) == catalog_service.protocol_categories(value)
    for value in (None, [], [0, 1], [0.2, 0.8], [0.1, 0.9], [20, 80], [0.5, 2], "bad"):
        assert audits.soc_interval_group(value) == catalog_service.soc_interval_group(value)


def test_quality_flags_match_legacy_inspection() -> None:
    cases = [
        (metadata(), 25, 30),
        (metadata(), None, 30),
        (metadata(), 0, 30),
        (metadata(), 25.5, 30),
        (metadata(), 40, 30),
        (metadata(SOC_interval=[80, 90]), 25, 30),
        (metadata(SOC_interval="bad"), 25, 30),
        (metadata(charge_protocol=None), 25, 30),
        (metadata(charge_protocol="bad"), 25, 30),
        (metadata(charge_protocol=[{}]), 25, 30),
        (metadata(charge_protocol=[{"start_soc": 2}]), 25, 30),
        (
            metadata(
                charge_protocol=[{"rate_in_C": 1, "current_in_A": 2}],
                discharge_protocol=[{"voltage_in_V": 3.0}],
            ),
            25,
            30,
        ),
    ]
    for values, label, max_cycle in cases:
        flags, protocol = audits.quality_audit(values, label, max_cycle)
        legacy = audit_data_quality.inspect_cell(
            {
                "metadata_json": json.dumps(values),
                "label_value": label,
                "max_cycle": max_cycle,
                "source": "MICH",
                "name": "a.pkl",
                "label_file": None,
                "cycle_count": 30,
            }
        )
        assert flags == legacy["flags"]
        assert protocol == legacy["protocol"]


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


def test_integrity_audit_matches_the_legacy_first_window_check() -> None:
    data = integrity_data()
    result = audits.integrity_audit(data)
    assert result == audit_early_cycles.inspect_data(data)
    assert result["inspected_records"] == 100
    assert result["invalid_numbers_in_window"] == 0
    assert result["missing_numbers_between_adjacent_records"] == 14
    assert result["core_equal_length_records"] == 98
    assert result["field_totals"]["temperature_in_C"]["absent"] == 1
    assert audits.integrity_issue_count(result) == 16


def test_integrity_summary_matches_the_legacy_per_source_summary() -> None:
    first = {"source": "MICH", **audits.integrity_audit(integrity_data())}
    second_data = integrity_data()
    second_data["cycle_data"] = second_data["cycle_data"][:40]
    second = {"source": "CALB", **audits.integrity_audit(second_data)}
    assert audits.summarize_integrity([first, second]) == audit_early_cycles.summarize(
        [first, second], 100
    )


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
    document = audits.manifest_document(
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

    csv_text = audits.render_manifest_csv(document)
    assert csv_text.startswith("\ufeff")
    assert "\r\n" in csv_text
    rows = list(csv.reader(io.StringIO(csv_text.lstrip("\ufeff"))))
    assert rows[0] == list(audits.CSV_COLUMNS)
    assert len(rows) == 3
    row = dict(zip(rows[0], rows[1], strict=True))
    assert row["inventory_fingerprint"] == "deadbeef"
    assert row["index_completed_at"] == "2026-01-01T00:00:00+00:00"
    assert audits.csv_safe("=1+1") == "'=1+1"
    assert audits.csv_safe(True) == "是"


def test_cell_audit_combines_protocol_flags_and_integrity() -> None:
    values = metadata(charge_protocol=[{}])
    result = audits.cell_audit(integrity_data(), 25, values, max_cycle=120)
    assert result["flags"] == ["charge_protocol_stage_without_numeric_control"]
    assert result["protocol"]["charge"]["stage_count"] == 1
    assert result["protocol"]["discharge"]["control_kinds"] == ["current_in_A"]
    assert result["integrity"]["inspected_records"] == 100
    assert audits.protocol_review(result["flags"]) is True

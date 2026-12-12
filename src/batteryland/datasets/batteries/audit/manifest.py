"""Build and render the descriptive delivery manifest."""

from __future__ import annotations

import csv
import hashlib
import io
import json
from collections import defaultdict
from typing import Any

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

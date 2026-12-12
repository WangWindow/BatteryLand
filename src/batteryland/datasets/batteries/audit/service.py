"""Route-facing classifications, audits and manifest built from analysis rows."""

from __future__ import annotations

import hashlib
import threading
from collections import Counter, defaultdict
from collections.abc import Callable, Sequence
from pathlib import Path, PurePosixPath
from typing import Any

from batteryland.common.errors import DomainError
from batteryland.common.time import utc_now
from batteryland.datasets.batteries.audit import classification, manifest, quality
from batteryland.datasets.batteries.audit import integrity as integrity_rules
from batteryland.datasets.batteries.reading.labels import DatasetLabelResolver
from batteryland.db.contracts import Record, UnitOfWorkFactory


def _rounded(value: Any) -> Any:
    """Round floats to the precision the overview UI displays (three decimals).

    The catalogue table and CSV render capacities with at most three fraction
    digits and labels with one; three decimals is therefore lossless on screen.
    Integers stay integers, so JSON types do not change.
    """
    return round(value, 3) if isinstance(value, float) else value


def _rounded_protocol(protocol: Any) -> Any:
    """Round the SOC audit floats nested in a stored protocol description."""
    if not isinstance(protocol, dict):
        return protocol
    result = {}
    for direction, value in protocol.items():
        if not isinstance(value, dict):
            result[direction] = value
            continue
        copied = dict(value)
        outside = copied.get("soc_outside_0_1")
        if isinstance(outside, list):
            copied["soc_outside_0_1"] = [
                {**entry, "value": _rounded(entry.get("value"))}
                if isinstance(entry, dict) and "value" in entry
                else entry
                for entry in outside
            ]
        result[direction] = copied
    return result


class AnalysisAuditService:
    """Serve the overview, quality, integrity and manifest views of stored analyses."""

    def __init__(
        self,
        units: UnitOfWorkFactory,
        labels: DatasetLabelResolver,
        *,
        dataset_roots: Sequence[Path] = (),
    ) -> None:
        self.units = units
        self.labels = labels
        self.dataset_roots = [path.resolve() for path in dataset_roots]
        # A handful of indexed counters and timestamps identify the analysis
        # state. Quality and integrity then avoid decoding every stored details
        # document again until an analysis or its status link advances.
        self._audit_cache: dict[str, tuple[tuple[Any, ...], Record]] = {}
        self._audit_lock = threading.Lock()

    # Reads -------------------------------------------------------------------

    def _rows(self, source_ids: Sequence[str] | None = None) -> list[Record]:
        with self.units() as unit:
            return unit.analysis.classification_rows(
                list(source_ids) if source_ids is not None else None
            )

    def _audit_state(self) -> Record:
        with self.units() as unit:
            return unit.analysis.audit_fingerprint()

    def _cached_audit(self, name: str, build: Callable[[Record], Record]) -> Record:
        state = self._audit_state()
        key = tuple(sorted(state.items()))
        with self._audit_lock:
            cached = self._audit_cache.get(name)
        if cached is not None and cached[0] == key:
            return dict(cached[1])
        value = build(state)
        with self._audit_lock:
            self._audit_cache[name] = (key, value)
        return dict(value)

    @staticmethod
    def _coverage_from(counts: Record) -> Record:
        pending = max(0, counts["total"] - counts["analyzed"] - counts["failed"])
        return {
            "analyzed": counts["analyzed"],
            "total": counts["total"],
            "failed": counts["failed"],
            "pending": pending,
        }

    def _coverage(self) -> Record:
        with self.units() as unit:
            counts = unit.analysis.counts()
        return self._coverage_from(counts)

    @staticmethod
    def _unique(rows: Sequence[Record]) -> list[Record]:
        """Keep the first row for each content digest; statistics count files once."""
        seen: set[str] = set()
        unique = []
        for row in rows:
            if row["content_sha256"] in seen:
                continue
            seen.add(row["content_sha256"])
            unique.append(row)
        return unique

    def _label_source(self, row: Record) -> str:
        folder = PurePosixPath(row["relative_key"]).parent.name
        return folder or row["source_name"]

    # Classifications ---------------------------------------------------------

    def classifications(
        self, cursor: str | None, limit: int, source_ids: Sequence[str] | None = None
    ) -> Record:
        """Page ready cells with the categories, protocol, flags and duplicate policy."""
        if limit < 1 or limit > 1000:
            raise DomainError("invalid_input", "Classification page size is between 1 and 1000")
        offset = self._offset(cursor)
        with self.units() as unit:
            keys = unit.analysis.classification_keys(
                list(source_ids) if source_ids is not None else None
            )
            seen: set[str] = set()
            indexed: list[tuple[Record, bool]] = []
            for key in keys:
                indexed.append((key, key["content_sha256"] in seen))
                seen.add(key["content_sha256"])
            page_keys = indexed[offset : offset + limit]
            rows = unit.analysis.classification_rows_for(
                [key["battery_id"] for key, _ in page_keys]
            )
        items = [
            self._classification(
                rows[key["battery_id"]],
                duplicate=duplicate,
            )
            for key, duplicate in page_keys
        ]
        next_offset = offset + len(items)
        return {
            "items": items,
            "next_cursor": str(next_offset) if next_offset < len(indexed) else None,
        }

    def _classification(self, row: Record, *, duplicate: bool) -> Record:
        metadata = row["metadata"] or {}
        details = row["details"] or {}
        integrity = details.get("integrity") or {}
        label = self.labels.label(row["root_alias"], self._label_source(row), row["file_name"])
        cycle_max = row["cycle_max"]
        return {
            "battery_id": row["battery_id"],
            "source_id": row["source_id"],
            "source_name": row["source_name"],
            "file_name": row["file_name"],
            "content_sha256": row["content_sha256"],
            "is_duplicate": duplicate,
            "label": _rounded(label),
            "cycle_count": row["cycle_count"],
            "cycle_max": cycle_max,
            "first_discharge_ah": _rounded(row["first_discharge_ah"]),
            "nominal_window_ah": _rounded(row["nominal_window_ah"]),
            "nominal_capacity_ah": _rounded(metadata.get("nominal_capacity_in_Ah")),
            "label_beyond_detail": label is not None
            and cycle_max is not None
            and label > cycle_max,
            "categories": classification.categories(metadata),
            "charge_rate_in_c": _rounded(
                classification.single_stage_rate(metadata.get("charge_protocol"))
            ),
            "discharge_rate_in_c": _rounded(
                classification.single_stage_rate(metadata.get("discharge_protocol"))
            ),
            "protocol": _rounded_protocol(details.get("protocol") or {}),
            "flags": details.get("flags") or [],
            "integrity_issues": integrity_rules.integrity_issue_count(integrity),
            "valid_discharge_points": row["valid_discharge_points"],
        }

    @staticmethod
    def _offset(cursor: str | None) -> int:
        if cursor is None:
            return 0
        try:
            value = int(cursor)
        except (TypeError, ValueError) as exc:
            raise DomainError("cursor_invalid", "Classification cursor is invalid") from exc
        if value < 0:
            raise DomainError("cursor_invalid", "Classification cursor is invalid")
        return value

    # Quality -----------------------------------------------------------------

    def quality(self) -> Record:
        value = self._cached_audit("quality", self._quality_value)
        return {
            "complete": value["complete"],
            "coverage": value["coverage"],
            "generated_at": utc_now(),
            "unique_cells": value["unique_cells"],
            "protocol_review_cells": value["protocol_review_cells"],
            "flag_counts": value["flag_counts"],
            "flag_labels": value["flag_labels"],
            "per_source": value["per_source"],
        }

    def _quality_value(self, state: Record) -> Record:
        rows = self._unique(self._rows())
        coverage = self._coverage_from(state)
        counts = dict(
            Counter(flag for row in rows for flag in (row["details"] or {}).get("flags") or [])
        )
        grouped: dict[tuple[str, str], list[Record]] = defaultdict(list)
        for row in rows:
            grouped[(row["source_id"], row["source_name"])].append(row)
        per_source = [
            {
                "source_id": source_id,
                "source_name": source_name,
                "cells": len(group),
                "flagged": sum(bool((row["details"] or {}).get("flags")) for row in group),
            }
            for (source_id, source_name), group in sorted(
                grouped.items(), key=lambda item: item[0][1]
            )
        ]
        return {
            "complete": coverage["analyzed"] == coverage["total"],
            "coverage": coverage,
            "unique_cells": len(rows),
            "protocol_review_cells": sum(
                quality.protocol_review((row["details"] or {}).get("flags") or []) for row in rows
            ),
            "flag_counts": counts,
            "flag_labels": quality.FLAG_LABELS,
            "per_source": per_source,
        }

    # Integrity ---------------------------------------------------------------

    def integrity(self) -> Record:
        value = self._cached_audit("integrity", self._integrity_value)
        return {
            "complete": value["complete"],
            "coverage": value["coverage"],
            "window_records": value["window_records"],
            "generated_at": utc_now(),
            "summary": value["summary"],
            "per_source": value["per_source"],
        }

    def _integrity_value(self, state: Record) -> Record:
        rows = self._unique(self._rows())
        cells = []
        for row in rows:
            integrity = (row["details"] or {}).get("integrity") or {}
            if not integrity:
                continue
            cells.append({"source": row["source_name"], **integrity})
        summary = integrity_rules.summarize_integrity(cells)
        source_ids = {row["source_name"]: row["source_id"] for row in rows}
        per_source = [
            {
                "source_id": source_ids.get(item["source"]),
                "source_name": item["source"],
                **{key: value for key, value in item.items() if key != "source"},
            }
            for item in summary["sources"]
        ]
        coverage = self._coverage_from(state)
        return {
            "complete": coverage["analyzed"] == coverage["total"],
            "coverage": coverage,
            "window_records": integrity_rules.WINDOW,
            "summary": summary,
            "per_source": per_source,
        }

    # Manifest ----------------------------------------------------------------

    def manifest(self) -> tuple[dict[str, Any], str]:
        """Build the legacy JSON manifest and its CSV; fail when coverage is incomplete."""
        coverage = self._coverage()
        if coverage["analyzed"] != coverage["total"]:
            missing = max(0, coverage["total"] - coverage["analyzed"])
            raise DomainError(
                "conflict",
                f"仍有 {missing} 块电池尚未完成分析，统一数据清单暂不可用。",
            )
        rows = self._unique(self._rows())
        cells = [self._manifest_cell(row) for row in rows]
        cells.sort(key=lambda cell: (cell["source"], cell["name"]))
        generated_at = utc_now()
        with self.units() as unit:
            catalog = unit.catalog.status()
            latest_analysis = unit.analysis.latest_analysis_at()
        # Keep the snapshot marker stable across the JSON and CSV downloads.
        index_completed_at = catalog.get("completed_at") or latest_analysis or generated_at
        fingerprint = manifest.inventory_fingerprint(
            [
                {
                    "source": row["source_name"],
                    "name": row["file_name"],
                    "content_sha256": row["content_sha256"],
                }
                for row in rows
            ]
        )
        document = manifest.manifest_document(
            cells,
            generated_at=generated_at,
            dataset_root=self._dataset_root(),
            inventory_fingerprint_value=fingerprint,
            index_completed_at=index_completed_at,
        )
        csv_text = manifest.render_manifest_csv(document)
        document["csv_sha256"] = hashlib.sha256(csv_text.encode("utf-8")).hexdigest()
        return document, csv_text

    def _dataset_root(self) -> str:
        if not self.dataset_roots:
            return ""
        if len(self.dataset_roots) == 1:
            return str(self.dataset_roots[0])
        return ", ".join(str(path) for path in self.dataset_roots)

    def _manifest_cell(self, row: Record) -> Record:
        metadata = row["metadata"] or {}
        details = row["details"] or {}
        integrity = details.get("integrity") or {}
        protocol = details.get("protocol") or {}
        temperature = (integrity.get("field_totals") or {}).get("temperature_in_C") or {}
        inspected = integrity.get("inspected_records") or 0
        without_finite = (
            inspected
            - temperature.get("absent", 0)
            - temperature.get("empty", 0)
            - temperature.get("invalid_shape", 0)
            - temperature.get("with_finite_values", 0)
        )
        label = self.labels.label(row["root_alias"], self._label_source(row), row["file_name"])
        cycle_max = row["cycle_max"]
        charge = protocol.get("charge") or {}
        discharge = protocol.get("discharge") or {}
        return {
            "source": row["source_name"],
            "name": row["file_name"],
            "label_value": label,
            "label_file": self.labels.label_file(
                row["root_alias"], self._label_source(row), row["file_name"]
            ),
            "cycle_count": row["cycle_count"],
            "first_record_cycle": integrity.get("first_number"),
            "min_cycle": row["cycle_min"],
            "max_cycle": cycle_max,
            "label_beyond_detail": label is not None
            and cycle_max is not None
            and label > cycle_max,
            "nominal_capacity_ah": metadata.get("nominal_capacity_in_Ah"),
            "cathode_raw": metadata.get("cathode_material"),
            "anode_raw": metadata.get("anode_material"),
            "form_factor_raw": metadata.get("form_factor"),
            "soc_interval": metadata.get("SOC_interval"),
            "charge_stage_count": charge.get("stage_count", 0),
            "charge_numeric_controls": charge.get("control_kinds", []),
            "discharge_stage_count": discharge.get("stage_count", 0),
            "discharge_numeric_controls": discharge.get("control_kinds", []),
            "quality_flags": details.get("flags") or [],
            "inspected_records": inspected,
            "first_window_is_1_to_100": inspected == 100
            and bool(integrity.get("first_window_is_1_to_n")),
            "number_gaps_in_first_100": integrity.get(
                "missing_numbers_between_adjacent_records", 0
            ),
            "core_with_finite_records": integrity.get("core_with_finite_records", 0),
            "core_equal_length_records": integrity.get("core_equal_length_records", 0),
            "temperature_absent_records": temperature.get("absent", 0),
            "temperature_no_finite_records": max(0, without_finite),
            "size_bytes": row["file_size_bytes"],
            "mtime_ns": row["modified_at_ns"],
        }

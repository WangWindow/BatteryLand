"""Original BatteryLife metadata and Cycle calculations for trusted source files."""

from __future__ import annotations

import json
import re
import threading
from collections import OrderedDict
from pathlib import Path

from batteryland.datasets.analysis.rules import (
    META_FIELDS,
    cell_files,
    cell_summary,
    cycle_incremental,
    cycle_sample,
    finite_number,
    json_value,
    load_cell,
    logical_name,
    max_finite,
)

__all__ = [
    "META_FIELDS",
    "BatteryDataset",
    "finite_number",
    "json_value",
    "max_finite",
]


class BatteryDataset:
    def __init__(self, root: Path):
        self.root = root.resolve()
        label_dir = self.root / "Life labels"
        if not self.root.is_dir() or not label_dir.is_dir():
            raise ValueError(f"找不到 BatteryLife 数据集或 Life labels 目录：{self.root}")

        labels = {}
        for path in sorted(label_dir.glob("*.json")):
            with path.open("r", encoding="utf-8") as stream:
                labels.update(json.load(stream))

        self.paths = {}
        self.catalogue = {}
        for folder in sorted(self.root.iterdir()):
            if not folder.is_dir() or folder.name in {
                "Life labels",
                "seen_unseen_labels",
                "total_MICH",
            }:
                continue
            cells = []
            for path in cell_files(folder):
                name = logical_name(path)
                key = (folder.name, name)
                self.paths[key] = path
                label_key = name
                if folder.name == "Tongji":
                    # The provided label JSON uses -#N, whereas processed files use --N.
                    label_key = re.sub(r"--(\d+)\.pkl$", r"-#\1.pkl", name)
                label = labels.get(name, labels.get(label_key))
                cells.append(
                    {
                        "name": name,
                        "label": finite_number(label),
                        "size_mb": round(path.stat().st_size / 1024**2, 1),
                    }
                )
            if cells:
                self.catalogue[folder.name] = cells

        self._raw_key = None
        self._raw_data = None
        self._summaries = OrderedDict()
        self._lock = threading.RLock()

    def catalog(self):
        return {"sources": self.catalogue, "root": str(self.root)}

    def _path(self, source: str, cell: str) -> Path:
        try:
            return self.paths[(source, cell)]
        except KeyError as exc:
            raise KeyError("未找到这块电池") from exc

    def _label(self, source: str, cell: str):
        return next(item["label"] for item in self.catalogue[source] if item["name"] == cell)

    def raw(self, source: str, cell: str):
        key = (source, cell)
        path = self._path(*key)
        with self._lock:
            if self._raw_key != key:
                data = load_cell(path)
                if not isinstance(data, dict) or not isinstance(data.get("cycle_data"), list):
                    raise ValueError("电池文件不符合预期的 BatteryLife 格式")
                self._raw_key, self._raw_data = key, data
            return self._raw_data

    def summary(self, source: str, cell: str):
        key = (source, cell)
        self._path(*key)
        with self._lock:
            if key in self._summaries:
                self._summaries.move_to_end(key)
                return self._summaries[key]

        result = cell_summary(self.raw(*key), source, cell, self._label(source, cell))
        with self._lock:
            self._summaries[key] = result
            self._summaries.move_to_end(key)
            while len(self._summaries) > 8:
                self._summaries.popitem(last=False)
        return result

    def cycle(self, source: str, cell: str, index: int):
        cycles = self.raw(source, cell)["cycle_data"]
        if index < 0 or index >= len(cycles):
            raise ValueError("cycle 序号超出范围")
        return cycle_sample(cycles[index], index)

    def incremental_capacity(self, source: str, cell: str, index: int):
        cycles = self.raw(source, cell)["cycle_data"]
        if index < 0 or index >= len(cycles):
            raise ValueError("cycle 序号超出范围")
        cycle = cycles[index]
        return cycle_incremental(cycle, index)

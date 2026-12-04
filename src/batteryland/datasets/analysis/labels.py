"""Lazy access to the provider's BatteryLife life labels."""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path

from batteryland.datasets.analysis.rules import finite_number


class LabelDirectory:
    """Read the provider label JSON files once, on first lookup."""

    def __init__(self, root: Path | None) -> None:
        self.root = root
        self._labels: dict[str, tuple[float | None, str]] | None = None
        self._lock = threading.Lock()

    def _load(self) -> dict[str, tuple[float | None, str]]:
        labels: dict[str, tuple[float | None, str]] = {}
        if self.root is not None and self.root.is_dir():
            for path in sorted(self.root.glob("*.json")):
                try:
                    with path.open("r", encoding="utf-8") as stream:
                        payload = json.load(stream)
                except OSError, ValueError:
                    continue
                if isinstance(payload, dict):
                    for name, value in payload.items():
                        if isinstance(name, str):
                            labels[name] = (finite_number(value), path.name)
        return labels

    def _values(self) -> dict[str, tuple[float | None, str]]:
        with self._lock:
            if self._labels is None:
                self._labels = self._load()
            return self._labels

    def _entry(self, source: str, file_name: str) -> tuple[float | None, str] | None:
        labels = self._values()
        key = file_name
        if source == "Tongji":
            # The provided label JSON uses -#N, whereas processed files use --N.
            key = re.sub(r"--(\d+)\.pkl$", r"-#\1.pkl", file_name)
        return labels.get(file_name, labels.get(key))

    def label(self, source: str, file_name: str) -> float | None:
        """Return the life label for one logical cell name, if the provider has one."""
        entry = self._entry(source, file_name)
        return entry[0] if entry is not None else None

    def label_file(self, source: str, file_name: str) -> str | None:
        """Return the provider JSON file that supplied the label, if any."""
        entry = self._entry(source, file_name)
        return entry[1] if entry is not None else None

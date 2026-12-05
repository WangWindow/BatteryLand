"""Lazy access to provider-owned or dataset-owned BatteryLife life labels."""

from __future__ import annotations

import json
import re
import threading
from pathlib import Path

from batteryland.datasets.analysis.rules import finite_number
from batteryland.datasets.descriptor import DatasetDescriptors


class LabelDirectory:
    """Read label JSON files lazily.

    Provider-owned labels carry the historical Tongji naming quirk; a dataset
    descriptor's own labels are matched exactly.  Provider labels are pinned by
    the provider revision, so they load once.  Dataset-owned labels are
    maintained by the administrator, so ``reload_on_change`` re-checks each
    file's size and mtime before a lookup and reloads when anything changes.
    """

    def __init__(
        self,
        root: Path | None,
        *,
        remap_tongji: bool = True,
        reload_on_change: bool = False,
    ) -> None:
        self.root = root
        self.remap_tongji = remap_tongji
        self.reload_on_change = reload_on_change
        self._labels: dict[str, tuple[float | None, str]] | None = None
        self._signature: tuple[tuple[str, int, int], ...] | None = None
        self._lock = threading.Lock()

    def _file_signature(self) -> tuple[tuple[str, int, int], ...]:
        entries: list[tuple[str, int, int]] = []
        if self.root is None:
            return ()
        try:
            paths = sorted(self.root.glob("*.json"))
        except OSError:
            return ()
        for path in paths:
            try:
                stat = path.stat()
            except OSError:
                continue
            entries.append((path.name, stat.st_size, stat.st_mtime_ns))
        return tuple(entries)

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
                self._signature = self._file_signature()
            elif self.reload_on_change:
                signature = self._file_signature()
                if signature != self._signature:
                    self._labels = self._load()
                    self._signature = signature
            return self._labels

    def _entry(self, source: str, file_name: str) -> tuple[float | None, str] | None:
        labels = self._values()
        key = file_name
        if self.remap_tongji and source == "Tongji":
            # The provided label JSON uses -#N, whereas processed files use --N.
            key = re.sub(r"--(\d+)\.pkl$", r"-#\1.pkl", file_name)
        return labels.get(file_name, labels.get(key))

    def label(self, source: str, file_name: str) -> float | None:
        """Return the life label for one logical cell name, if available."""
        entry = self._entry(source, file_name)
        return entry[0] if entry is not None else None

    def label_file(self, source: str, file_name: str) -> str | None:
        """Return the JSON file that supplied the label, if any."""
        entry = self._entry(source, file_name)
        return entry[1] if entry is not None else None


class DatasetLabelResolver:
    """Resolve a cell's label through its root's descriptor, with provider fallback.

    A descriptor's ``labels`` directory wins for that root.  Roots without a
    usable descriptor keep reading the provider checkout exactly as before.
    """

    def __init__(self, descriptors: DatasetDescriptors, provider_root: Path) -> None:
        self.descriptors = descriptors
        self.provider = LabelDirectory(
            provider_root / "datasets/batteryLife/Life labels", remap_tongji=True
        )
        self._directories: dict[str, LabelDirectory] = {}
        self._lock = threading.Lock()

    def _directory(self, root_alias: str | None) -> LabelDirectory:
        if not root_alias or root_alias not in self.descriptors.roots:
            return self.provider
        descriptor = self.descriptors.for_root(root_alias)
        if descriptor.labels_dir is None:
            return self.provider
        with self._lock:
            directory = self._directories.get(root_alias)
            if directory is None or directory.root != descriptor.labels_dir:
                directory = LabelDirectory(
                    descriptor.labels_dir, remap_tongji=False, reload_on_change=True
                )
                self._directories[root_alias] = directory
            return directory

    def label(self, root_alias: str | None, source: str, file_name: str) -> float | None:
        return self._directory(root_alias).label(source, file_name)

    def label_file(self, root_alias: str | None, source: str, file_name: str) -> str | None:
        return self._directory(root_alias).label_file(source, file_name)

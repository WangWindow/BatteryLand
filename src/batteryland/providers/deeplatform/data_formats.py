"""DeepPlatform's split and label formats behind the provider capability."""

from __future__ import annotations

import json
import math
import re
import threading
from dataclasses import replace
from pathlib import Path, PurePosixPath
from typing import Any

from batteryland.common.errors import DomainError
from batteryland.common.serialization import load_json
from batteryland.providers.data_formats import SplitManifest

SPLIT_FOLDER = Path("datasets/batteryLife/data_split")
LABEL_FOLDER = Path("datasets/batteryLife/Life labels")
PARTITIONS = ("train", "val", "test")
_TONGJI_SOURCE = "Tongji"


def split_manifest(source_ref: str, payload: Any) -> SplitManifest:
    """Validate one decoded DeepPlatform split document.

    The helper is public so tests and readers can validate a decoded payload
    without going through JSON bytes.
    """
    if (
        not isinstance(payload, dict)
        or set(payload) != {"dataset", *PARTITIONS}
        or not isinstance(payload["dataset"], str)
        or not payload["dataset"].strip()
    ):
        raise DomainError("invalid_input", "Split import requires dataset, train, val and test")
    partitions: dict[str, tuple[str, ...]] = {}
    for partition in PARTITIONS:
        members = payload[partition]
        if not isinstance(members, list) or any(
            not isinstance(item, str)
            or not item.strip()
            or item != item.strip()
            or "\x00" in item
            or "\\" in item
            or PurePosixPath(item).name != item
            or item in {".", ".."}
            for item in members
        ):
            raise DomainError("invalid_input", f"Split {partition} must contain plain file names")
        partitions[partition] = tuple(members)
    return SplitManifest(
        source_ref=source_ref,
        dataset=payload["dataset"],
        train=partitions["train"],
        val=partitions["val"],
        test=partitions["test"],
    )


def _finite_number(value: Any) -> float | None:
    try:
        number = float(value)
    except TypeError, ValueError:
        return None
    return number if math.isfinite(number) else None


class _LabelDirectory:
    """Read label JSON files lazily in DeepPlatform's one-object-per-source format."""

    def __init__(
        self,
        root: Path | None,
        *,
        remap_tongji: bool,
        reload_on_change: bool,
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
                            labels[name] = (_finite_number(value), path.name)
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
        if self.remap_tongji and source == _TONGJI_SOURCE:
            # The provided Tongji label JSON uses -#N, whereas processed files use --N.
            key = re.sub(r"--(\d+)\.pkl$", r"-#\1.pkl", file_name)
        return labels.get(file_name, labels.get(key))

    def label(self, source: str, file_name: str) -> float | None:
        entry = self._entry(source, file_name)
        return entry[0] if entry is not None else None

    def label_file(self, source: str, file_name: str) -> str | None:
        entry = self._entry(source, file_name)
        return entry[1] if entry is not None else None


class DeeplatformDataFormats:
    """Split manifests and labels read from the pinned DeepPlatform checkout."""

    def __init__(self, provider_root: Path) -> None:
        self.provider_root = provider_root
        self._provider_labels: _LabelDirectory | None = None
        self._lock = threading.Lock()

    def read_split(self, content: bytes) -> SplitManifest:
        return split_manifest("", load_json(content))

    def split_manifests(self) -> tuple[SplitManifest, ...] | None:
        folder = self.provider_root / SPLIT_FOLDER
        if not folder.is_dir():
            return None
        manifests: list[SplitManifest] = []
        for path in sorted(folder.glob("*.json")):
            content = path.read_bytes()
            source_ref = path.relative_to(self.provider_root).as_posix()
            manifests.append(
                replace(self.read_split(content), source_ref=source_ref, content=content)
            )
        return tuple(manifests)

    def provider_labels(self) -> _LabelDirectory:
        with self._lock:
            if self._provider_labels is None:
                self._provider_labels = _LabelDirectory(
                    self.provider_root / LABEL_FOLDER,
                    remap_tongji=True,
                    reload_on_change=False,
                )
            return self._provider_labels

    def dataset_labels(self, root: Path) -> _LabelDirectory:
        return _LabelDirectory(root, remap_tongji=False, reload_on_change=True)

"""Lazy access to provider-owned or dataset-owned life labels."""

from __future__ import annotations

import threading
from pathlib import Path

from batteryland.datasets.descriptor import DatasetDescriptors
from batteryland.providers.data_formats import LabelReader, ProviderDataFormats


class DatasetLabelResolver:
    """Resolve a cell's label through its root's descriptor, with provider fallback.

    A descriptor's ``labels`` directory wins for that root.  Roots without a
    usable descriptor keep reading the provider-owned directory.  Both readers
    are supplied by the provider's data-format capability, so the core never
    sees a provider path or file-naming rule.
    """

    def __init__(self, descriptors: DatasetDescriptors, formats: ProviderDataFormats) -> None:
        self.descriptors = descriptors
        self.formats = formats
        self.provider = formats.provider_labels()
        self._directories: dict[str, LabelReader] = {}
        self._paths: dict[str, Path] = {}
        self._lock = threading.Lock()

    def _directory(self, root_alias: str | None) -> LabelReader:
        if not root_alias or root_alias not in self.descriptors.roots:
            return self.provider
        descriptor = self.descriptors.for_root(root_alias)
        if descriptor.labels_dir is None:
            return self.provider
        path = descriptor.labels_dir
        with self._lock:
            directory = self._directories.get(root_alias)
            if directory is None or self._paths.get(root_alias) != path:
                directory = self.formats.dataset_labels(path)
                self._directories[root_alias] = directory
                self._paths[root_alias] = path
            return directory

    def label(self, root_alias: str | None, source: str, file_name: str) -> float | None:
        return self._directory(root_alias).label(source, file_name)

    def label_file(self, root_alias: str | None, source: str, file_name: str) -> str | None:
        return self._directory(root_alias).label_file(source, file_name)

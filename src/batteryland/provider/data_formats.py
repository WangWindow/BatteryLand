"""Provider-owned dataset formats exposed as a framework-agnostic capability.

The dataset core indexes split documents and life labels without knowing where a
provider keeps them or how its filenames are spelled.  A provider returns
:class:`SplitManifest` records and :class:`LabelReader` objects through
:class:`ProviderDataFormats`; callers only see canonical records and the two
label operations.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Protocol, runtime_checkable

from batteryland.db.contracts import Record


@dataclass(frozen=True, slots=True)
class SplitManifest:
    """One validated split document in the provider's canonical form.

    ``source_ref`` identifies the document for stable split identities.
    ``root_alias`` is attached by the catalog when a built-in manifest is bound
    to one configured dataset root; provider readers leave it unset.
    ``content`` keeps the original document bytes when they were read from a
    file, so registering a split does not change its content hash.
    """

    source_ref: str
    dataset: str
    train: tuple[str, ...]
    val: tuple[str, ...]
    test: tuple[str, ...]
    root_alias: str | None = None
    content: bytes | None = None

    def document(self) -> Record:
        """Return the split document in its serialised provider shape."""
        return {
            "dataset": self.dataset,
            "train": list(self.train),
            "val": list(self.val),
            "test": list(self.test),
        }

    def file_names(self) -> set[str]:
        """Return every member file name across the three partitions."""
        return {*self.train, *self.val, *self.test}


@runtime_checkable
class LabelReader(Protocol):
    """Read one label directory in the provider's label file format."""

    def label(self, source: str, file_name: str) -> float | None:
        """Return the life label for one logical cell name, if available."""
        ...

    def label_file(self, source: str, file_name: str) -> str | None:
        """Return the JSON file that supplied the label, if any."""
        ...


@runtime_checkable
class ProviderDataFormats(Protocol):
    """Data-format capability the dataset core receives from its provider."""

    def split_manifests(self) -> tuple[SplitManifest, ...] | None:
        """Return the provider's built-in split manifests.

        ``None`` means the provider ships no built-in split folder, so existing
        registered built-ins must be left untouched.
        """
        ...

    def read_split(self, content: bytes) -> SplitManifest:
        """Parse and validate one provider-format split document.

        Raises:
            DomainError: The document is not a valid provider split.
        """
        ...

    def provider_labels(self) -> LabelReader:
        """Read labels that ship with the provider revision."""
        ...

    def dataset_labels(self, root: Path) -> LabelReader:
        """Read a dataset-owned directory in the provider's label format."""
        ...

"""Optional per-root dataset descriptor read from ``batteryland.datasets.json``.

The descriptor belongs to the data.  An administrator drops one file at the top
of a registered dataset root; the platform only indexes it.  A root without a
descriptor keeps the provider-owned defaults, and a broken descriptor never
fails a scan: its problems are collected as issues and the omitted fields fall
back to the defaults.

Schema 1 (all fields except ``schema`` are optional)::

    {
      "schema": 1,
      "name": "...", "description": "...", "owner": "...", "version": "...",
      "labels": "metadata/labels",
      "seen_unseen_labels": "metadata/seen-unseen",
      "splits": "metadata/splits",
      "datasets": {"CALCE": {"description": "...", "category": "..."}}
    }

Every directory is relative to the root and must stay inside it.
"""

from __future__ import annotations

import json
import threading
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Any

from batteryland.common.errors import DomainError
from batteryland.provider.data_formats import ProviderDataFormats

DESCRIPTOR_FILENAME = "batteryland.datasets.json"
DESCRIPTOR_SCHEMA = 1
KNOWN_KEYS = frozenset(
    {
        "schema",
        "name",
        "description",
        "owner",
        "version",
        "labels",
        "seen_unseen_labels",
        "splits",
        "datasets",
    }
)


@dataclass(frozen=True, slots=True)
class DescriptorIssue:
    """One non-fatal descriptor problem surfaced to the interface."""

    code: str
    message: str
    path: str

    def record(self) -> dict[str, str]:
        return {"code": self.code, "message": self.message, "path": self.path}


@dataclass(frozen=True, slots=True)
class DatasetEntry:
    """Per-folder information an administrator attached to a dataset."""

    description: str | None = None
    category: Any = None

    def record(self) -> dict[str, Any]:
        return {"description": self.description, "category": self.category}


@dataclass(frozen=True, slots=True)
class RootDescriptor:
    """The resolved descriptor of one configured dataset root."""

    alias: str
    root: Path
    path: Path
    present: bool = False
    schema: int | None = None
    name: str | None = None
    description: str | None = None
    owner: str | None = None
    version: str | None = None
    labels_dir: Path | None = None
    seen_unseen_dir: Path | None = None
    splits_dir: Path | None = None
    datasets: dict[str, DatasetEntry] = field(default_factory=dict)
    issues: tuple[DescriptorIssue, ...] = ()

    def record(self) -> dict[str, Any]:
        return {
            "present": self.present,
            "schema_version": self.schema,
            "name": self.name,
            "description": self.description,
            "owner": self.owner,
            "version": self.version,
            "datasets": [{"name": name, **entry.record()} for name, entry in self.datasets.items()],
            "issues": [issue.record() for issue in self.issues],
        }


@dataclass(frozen=True, slots=True)
class _ParsedDescriptor:
    """The file-stamp cache result: static fields only, directories unresolved.

    Referenced directories are deliberately not resolved here.  Their
    existence is re-checked on every call so a directory created after the
    descriptor was written takes effect at the next scan without touching the
    descriptor or restarting the process.
    """

    present: bool = False
    schema: int | None = None
    name: str | None = None
    description: str | None = None
    owner: str | None = None
    version: str | None = None
    labels: str | None = None
    seen_unseen: str | None = None
    splits: str | None = None
    datasets: dict[str, DatasetEntry] = field(default_factory=dict)
    issues: tuple[DescriptorIssue, ...] = ()


def _issue(issues: list[DescriptorIssue], code: str, message: str, path: str) -> None:
    issues.append(DescriptorIssue(code=code, message=message, path=path))


def _text(payload: dict[str, Any], key: str, issues: list[DescriptorIssue]) -> str | None:
    value = payload.get(key)
    if value is None:
        return None
    if not isinstance(value, str):
        _issue(issues, "invalid_field", f"{key} must be a string", key)
        return None
    return value


def _relative_directory(
    payload: dict[str, Any],
    key: str,
    issues: list[DescriptorIssue],
) -> str | None:
    """Validate and normalise a directory field without checking existence."""
    value = payload.get(key)
    if value is None:
        return None
    if not isinstance(value, str) or not value.strip():
        _issue(issues, "invalid_field", f"{key} must be a relative directory path", key)
        return None
    if Path(value).is_absolute():
        _issue(issues, "absolute_path", f"{key} must be relative to the dataset root", key)
        return None
    if "\\" in value or "\x00" in value:
        _issue(issues, "invalid_path", f"{key} must be a POSIX path inside the root", key)
        return None
    parts: list[str] = []
    for part in PurePosixPath(value).parts:
        if part in {"", "."}:
            continue
        if part == "..":
            if not parts:
                _issue(issues, "path_escape", f"{key} escapes the dataset root", key)
                return None
            parts.pop()
            continue
        parts.append(part)
    if not parts:
        _issue(issues, "path_escape", f"{key} escapes the dataset root", key)
        return None
    return PurePosixPath(*parts).as_posix()


def _resolve_directory(
    resolved_root: Path,
    relative: str | None,
    key: str,
    issues: list[DescriptorIssue],
) -> Path | None:
    """Re-check existence and containment for one referenced directory."""
    if relative is None:
        return None
    try:
        target = (resolved_root / relative).resolve()
    except OSError:
        _issue(issues, "missing_directory", f"{key} cannot be resolved", relative)
        return None
    if target == resolved_root or not target.is_relative_to(resolved_root):
        _issue(issues, "path_escape", f"{key} escapes the dataset root", key)
        return None
    if not target.is_dir():
        _issue(issues, "missing_directory", f"{key} directory does not exist", relative)
        return None
    return target


def _datasets(payload: dict[str, Any], issues: list[DescriptorIssue]) -> dict[str, DatasetEntry]:
    value = payload.get("datasets")
    if value is None:
        return {}
    if not isinstance(value, dict):
        _issue(issues, "invalid_field", "datasets must be an object", "datasets")
        return {}
    entries: dict[str, DatasetEntry] = {}
    for raw_name, raw_entry in value.items():
        name = str(raw_name)
        if (
            not isinstance(raw_name, str)
            or not raw_name.strip()
            or raw_name in {".", ".."}
            or "/" in raw_name
            or "\\" in raw_name
            or "\x00" in raw_name
        ):
            _issue(
                issues,
                "invalid_dataset_name",
                "datasets keys must be plain folder names",
                name,
            )
            continue
        if not isinstance(raw_entry, dict):
            _issue(
                issues,
                "invalid_field",
                "a dataset entry must be an object",
                f"datasets.{name}",
            )
            entries[name] = DatasetEntry()
            continue
        for key in raw_entry:
            if key not in {"description", "category"}:
                _issue(
                    issues,
                    "unknown_key",
                    f"unknown dataset key {key!r}",
                    f"datasets.{name}.{key}",
                )
        description = raw_entry.get("description")
        if description is not None and not isinstance(description, str):
            _issue(
                issues,
                "invalid_field",
                "dataset description must be a string",
                f"datasets.{name}.description",
            )
            description = None
        entries[name] = DatasetEntry(description=description, category=raw_entry.get("category"))
    return entries


def _split_manifests(
    folder: Path, formats: ProviderDataFormats, issues: list[DescriptorIssue]
) -> None:
    """Report split files the provider format would reject; never raise."""
    for path in sorted(folder.glob("*.json")):
        try:
            formats.read_split(path.read_bytes())
        except OSError, DomainError:
            _issue(
                issues,
                "invalid_split_manifest",
                "split manifest is not in the provider's split format",
                path.name,
            )


def _parse_payload(root: Path, payload: Any) -> _ParsedDescriptor:
    """Validate a decoded descriptor into static fields; never raises."""
    issues: list[DescriptorIssue] = []
    if not isinstance(payload, dict):
        _issue(issues, "invalid_document", "descriptor must be a JSON object", DESCRIPTOR_FILENAME)
        return _ParsedDescriptor(present=True, issues=tuple(issues))

    schema = payload.get("schema")
    if type(schema) is not int or schema != DESCRIPTOR_SCHEMA:
        _issue(
            issues,
            "unsupported_schema",
            f"schema must be the integer {DESCRIPTOR_SCHEMA}",
            "schema",
        )
        return _ParsedDescriptor(present=True, issues=tuple(issues))

    for key in payload:
        if key not in KNOWN_KEYS:
            _issue(issues, "unknown_key", f"unknown key {key!r}", str(key))

    return _ParsedDescriptor(
        present=True,
        schema=schema,
        name=_text(payload, "name", issues),
        description=_text(payload, "description", issues),
        owner=_text(payload, "owner", issues),
        version=_text(payload, "version", issues),
        labels=_relative_directory(payload, "labels", issues),
        seen_unseen=_relative_directory(payload, "seen_unseen_labels", issues),
        splits=_relative_directory(payload, "splits", issues),
        datasets=_datasets(payload, issues),
        issues=tuple(issues),
    )


def _materialize(
    parsed: _ParsedDescriptor,
    alias: str,
    root: Path,
    *,
    validate_splits: bool = False,
    formats: ProviderDataFormats | None = None,
) -> RootDescriptor:
    """Resolve the referenced directories and build the public descriptor."""
    issues = list(parsed.issues)
    resolved_root = root.resolve()
    labels_dir = _resolve_directory(resolved_root, parsed.labels, "labels", issues)
    seen_unseen_dir = _resolve_directory(
        resolved_root, parsed.seen_unseen, "seen_unseen_labels", issues
    )
    splits_dir = _resolve_directory(resolved_root, parsed.splits, "splits", issues)
    if validate_splits and splits_dir is not None and formats is not None:
        _split_manifests(splits_dir, formats, issues)
    return RootDescriptor(
        alias=alias,
        root=root,
        path=root / DESCRIPTOR_FILENAME,
        present=parsed.present,
        schema=parsed.schema,
        name=parsed.name,
        description=parsed.description,
        owner=parsed.owner,
        version=parsed.version,
        labels_dir=labels_dir,
        seen_unseen_dir=seen_unseen_dir,
        splits_dir=splits_dir,
        datasets=parsed.datasets,
        issues=tuple(issues),
    )


def parse_descriptor(
    alias: str,
    root: Path,
    payload: Any,
    formats: ProviderDataFormats | None = None,
) -> RootDescriptor:
    """Validate a decoded descriptor; every problem is an issue, never an error."""
    return _materialize(
        _parse_payload(root, payload), alias, root, validate_splits=True, formats=formats
    )


def _read_parsed(root: Path) -> _ParsedDescriptor:
    """Read and parse one descriptor file without resolving referenced dirs."""
    path = root / DESCRIPTOR_FILENAME
    try:
        content = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return _ParsedDescriptor()
    except OSError as exc:
        return _ParsedDescriptor(
            present=True,
            issues=(
                DescriptorIssue(
                    code="unreadable",
                    message=f"descriptor cannot be read: {exc}",
                    path=DESCRIPTOR_FILENAME,
                ),
            ),
        )
    try:
        payload = json.loads(content)
    except ValueError as exc:
        return _ParsedDescriptor(
            present=True,
            issues=(
                DescriptorIssue(
                    code="invalid_json",
                    message=f"descriptor is not valid JSON: {exc}",
                    path=DESCRIPTOR_FILENAME,
                ),
            ),
        )
    return _parse_payload(root, payload)


def load_descriptor(
    alias: str, root: Path, formats: ProviderDataFormats | None = None
) -> RootDescriptor:
    """Read, validate and resolve one root's descriptor without ever raising."""
    return _materialize(
        _read_parsed(root),
        alias,
        root,
        validate_splits=True,
        formats=formats,
    )


def _signature(path: Path) -> tuple[Any, ...]:
    try:
        stat = path.stat()
    except OSError:
        return ("missing",)
    return (
        stat.st_dev,
        stat.st_ino,
        stat.st_size,
        stat.st_mtime_ns,
        stat.st_ctime_ns,
    )


class DatasetDescriptors:
    """Cache descriptor parsing by file stamp; re-check directories every call.

    The catalog already detects change by file stamps, so a cheap ``stat``
    invalidates the parsed descriptor as soon as the file is replaced, touched,
    or removed.  Referenced directories are resolved and checked on every call
    (one stat per referenced directory) so creating a previously missing
    directory takes effect at the next scan without touching the descriptor or
    restarting the process.
    """

    def __init__(self, roots: dict[str, Path], formats: ProviderDataFormats | None = None) -> None:
        self.roots = dict(roots)
        self.formats = formats
        self._cache: dict[str, tuple[tuple[Any, ...], _ParsedDescriptor]] = {}
        self._lock = threading.Lock()

    def for_root(
        self,
        alias: str,
        root: Path | None = None,
        *,
        validate_splits: bool = False,
    ) -> RootDescriptor:
        root = root if root is not None else self.roots.get(alias)
        if root is None:
            return RootDescriptor(alias=alias, root=Path(alias), path=Path(alias))
        key = str(root)
        signature = _signature(root / DESCRIPTOR_FILENAME)
        with self._lock:
            cached = self._cache.get(key)
            parsed = cached[1] if cached is not None and cached[0] == signature else None
        if parsed is None:
            parsed = _read_parsed(root)
            with self._lock:
                self._cache[key] = (signature, parsed)
        return _materialize(
            parsed,
            alias,
            root,
            validate_splits=validate_splits,
            formats=self.formats,
        )

    def for_roots(self) -> dict[str, RootDescriptor]:
        return {alias: self.for_root(alias) for alias in sorted(self.roots)}

    def invalidate(self, alias: str | None = None) -> None:
        """Drop cached descriptors; ``alias=None`` drops every root."""
        with self._lock:
            if alias is None:
                self._cache.clear()
                return
            root = self.roots.get(alias)
            if root is not None:
                self._cache.pop(str(root), None)

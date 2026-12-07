"""Read-only view of registered and on-disk bundles.

The service merges rows from ``installed_bundles`` with directories under
``<data dir>/bundles/<id>/<version>/`` that are not registered.  Every bundle
is verified on demand; nothing here installs, enables or imports one.
"""

from __future__ import annotations

import builtins
from dataclasses import dataclass
from functools import cmp_to_key
from pathlib import Path

from batteryland.bundles.api_version import compare, parse_version
from batteryland.bundles.manifest import (
    MANIFEST_FILENAME,
    BundleManifest,
    ManifestError,
    load_manifest,
)
from batteryland.bundles.verify import (
    BundleFinding,
    BundleVerification,
    verify_bundle,
)
from batteryland.common.errors import DomainError
from batteryland.db.contracts import Record, UnitOfWorkFactory

ORIGIN_REGISTERED = "registered"
ORIGIN_ON_DISK = "on_disk"


@dataclass
class _Candidate:
    summary: Record
    description: str
    directory: Path | None
    manifest: BundleManifest | None
    active: bool


def _version_order(left: str, right: str) -> int:
    try:
        left_version = parse_version(left)
    except ValueError:
        left_version = None
    try:
        right_version = parse_version(right)
    except ValueError:
        right_version = None
    if left_version is not None and right_version is not None:
        return -compare(left_version, right_version)
    if left_version is not None:
        return -1
    if right_version is not None:
        return 1
    return (right > left) - (right < left)


def _compare_candidates(left: _Candidate, right: _Candidate) -> int:
    if left.summary["id"] != right.summary["id"]:
        return -1 if left.summary["id"] < right.summary["id"] else 1
    return _version_order(left.summary["version"], right.summary["version"])


def _missing_directory(identity: str, version: str) -> BundleVerification:
    return BundleVerification(
        ok=False,
        findings=[
            BundleFinding(
                severity="error",
                message=f"登记了捆绑包 {identity} {version}，但找不到它的清单目录。",
            )
        ],
    )


class BundleService:
    def __init__(self, units: UnitOfWorkFactory | None, root: Path) -> None:
        self.units = units
        self.root = Path(root)

    def list(self, *, q: str | None, page: int, page_size: int) -> Record:
        candidates = self._candidates()
        term = (q or "").strip().casefold()
        if term:
            candidates = [
                item
                for item in candidates
                if term
                in " ".join(
                    [
                        item.summary["id"],
                        item.summary["name"],
                        item.summary["version"],
                        item.description,
                    ]
                ).casefold()
            ]
        total = len(candidates)
        start = (page - 1) * page_size
        return {
            "items": [item.summary for item in candidates[start : start + page_size]],
            "total": total,
            "page": page,
            "page_size": page_size,
        }

    def summaries(self) -> builtins.list[Record]:
        return [item.summary for item in self._candidates()]

    def detail(self, identity: str, version: str | None = None) -> Record:
        candidates = [item for item in self._candidates() if item.summary["id"] == identity]
        if not candidates:
            raise DomainError("not_found", f"没有找到捆绑包：{identity}")
        if version is not None:
            selected = next(
                (item for item in candidates if item.summary["version"] == version), None
            )
            if selected is None:
                raise DomainError("not_found", f"没有找到捆绑包：{identity} {version}")
        else:
            selected = next((item for item in candidates if item.active), candidates[0])
        value = dict(selected.summary)
        value["manifest"] = (
            None
            if selected.manifest is None
            else selected.manifest.model_dump(mode="json", by_alias=True, exclude_none=True)
        )
        value["versions"] = [item.summary["version"] for item in candidates]
        return value

    def _candidates(self) -> builtins.list[_Candidate]:
        merged: dict[tuple[str, str], _Candidate] = {}
        for row in self._registered_rows():
            candidate = self._registered_candidate(row)
            merged[(row["id"], row["version"])] = candidate
        for candidate in self._disk_candidates():
            merged.setdefault((candidate.summary["id"], candidate.summary["version"]), candidate)
        return sorted(merged.values(), key=cmp_to_key(_compare_candidates))

    def _registered_rows(self) -> builtins.list[Record]:
        if self.units is None:
            return []
        with self.units() as unit:
            return unit.bundles.list()

    def _registered_directory(self, row: Record) -> Path | None:
        standard = self.root / row["id"] / row["version"]
        if standard.is_dir():
            return standard
        source_ref = row.get("source_ref")
        if row.get("source") == "directory" and source_ref:
            path = Path(str(source_ref))
            if not path.is_absolute():
                path = self.root.parent / path
            if path.is_dir():
                return path
        return None

    def _registered_candidate(self, row: Record) -> _Candidate:
        identity = str(row["id"])
        version = str(row["version"])
        directory = self._registered_directory(row)
        if directory is None:
            verification = _missing_directory(identity, version)
            manifest = None
        else:
            verification = verify_bundle(directory)
            try:
                manifest = load_manifest(directory)
            except ManifestError:
                manifest = None
        summary = {
            "id": identity,
            "name": manifest.name if manifest is not None else identity,
            "version": version,
            "kind": manifest.kind if manifest is not None else "capability",
            "origin": ORIGIN_REGISTERED,
            "status": str(row.get("status") or "installed"),
            "verification": verification.model_dump(mode="json"),
        }
        return _Candidate(
            summary=summary,
            description=manifest.description if manifest is not None else "",
            directory=directory,
            manifest=manifest,
            active=bool(row.get("active")),
        )

    def _disk_candidates(self) -> builtins.list[_Candidate]:
        if not self.root.is_dir():
            return []
        found: builtins.list[_Candidate] = []
        for identity_dir in sorted(self.root.iterdir()):
            if not identity_dir.is_dir() or identity_dir.name.startswith("."):
                continue
            for version_dir in sorted(identity_dir.iterdir()):
                if not version_dir.is_dir() or version_dir.name.startswith("."):
                    continue
                if not (version_dir / MANIFEST_FILENAME).is_file() and not any(
                    version_dir.iterdir()
                ):
                    continue
                verification = verify_bundle(version_dir)
                try:
                    manifest = load_manifest(version_dir)
                except ManifestError:
                    manifest = None
                identity = identity_dir.name
                version = version_dir.name
                found.append(
                    _Candidate(
                        summary={
                            "id": identity,
                            "name": manifest.name if manifest is not None else identity,
                            "version": version,
                            "kind": manifest.kind if manifest is not None else "capability",
                            "origin": ORIGIN_ON_DISK,
                            "status": "unregistered",
                            "verification": verification.model_dump(mode="json"),
                        },
                        description=manifest.description if manifest is not None else "",
                        directory=version_dir,
                        manifest=manifest,
                        active=False,
                    )
                )
        return found

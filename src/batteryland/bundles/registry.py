"""First-party bundle registry: startup sync and operator rollback levers.

Only the packaged ``first_party/<slug>/<version>/`` tree is synced.  The sync is
idempotent: missing rows are inserted, changed manifest digests, permissions,
host ranges and source references are refreshed, and operator-controlled
``enabled``/``active`` flags are preserved while the selected version is still
shipped.  A removed active version is replaced by the newest verified enabled
version instead of leaving an orphaned active row behind.
"""

from __future__ import annotations

import logging
from functools import cmp_to_key
from pathlib import Path

from sqlalchemy import update

from batteryland.audit.record import OperationLogEntry, record_operation
from batteryland.bundles.api_version import compare, parse_version
from batteryland.bundles.host import PACKAGED_FIRST_PARTY_ROOT
from batteryland.bundles.manifest import (
    MANIFEST_FILENAME,
    BundleManifest,
    ManifestError,
    load_manifest,
    manifest_sha256,
)
from batteryland.bundles.verify import verify_bundle
from batteryland.common.errors import DomainError
from batteryland.common.time import utc_now
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.db.models import InstalledBundleRow

LOGGER = logging.getLogger(__name__)

SOURCE_FIRST_PARTY = "first_party"
ONNX_EXPORT_ID = "batteryland.onnx-export"
ONNX_EXPORT_VERSION = "1.0.0"
SAMPLE_PAGE_ID = "batteryland.sample-page"
SAMPLE_PAGE_VERSION = "1.0.0"


def first_party_manifests(root: Path) -> list[tuple[Path, BundleManifest]]:
    """Read every valid ``<slug>/<version>/manifest.json`` below ``root``.

    Directory slugs are filesystem names, not bundle identities; the manifest
    owns ``id`` and ``version``.  Invalid manifests are skipped and do not stop
    the rest of the sync.
    """
    directory = Path(root)
    if not directory.is_dir():
        return []
    found: list[tuple[Path, BundleManifest]] = []
    for candidate in sorted(directory.glob("*/*")):
        relative = candidate.relative_to(directory)
        if not candidate.is_dir() or any(part.startswith(".") for part in relative.parts):
            continue
        if not (candidate / MANIFEST_FILENAME).is_file():
            continue
        try:
            manifest = load_manifest(candidate)
        except ManifestError as exc:
            LOGGER.warning("跳过无效的第一方捆绑包 %s：%s", candidate, exc)
            continue
        found.append((candidate, manifest))
    return found


def first_party_directory(
    root: Path,
    identity: str,
    version: str,
    source_ref: str | None = None,
) -> Path | None:
    """Locate one synced first-party bundle directory.

    ``source_ref`` is the registry's relative directory name and wins when it
    still exists; otherwise the packaged scan finds a relocated wheel.
    """
    base = Path(root)
    if source_ref:
        reference = Path(source_ref)
        candidate = reference if reference.is_absolute() else base / reference
        if candidate.is_dir():
            return candidate
    for directory, manifest in first_party_manifests(base):
        if manifest.id == identity and manifest.version == version:
            return directory
    return None


def _version_order(left: Record, right: Record) -> int:
    try:
        left_version = parse_version(str(left["version"]))
        right_version = parse_version(str(right["version"]))
    except ValueError:
        return (str(right["version"]) > str(left["version"])) - (
            str(right["version"]) < str(left["version"])
        )
    return -compare(left_version, right_version)


def _compare_entries(left: tuple[Path, BundleManifest], right: tuple[Path, BundleManifest]) -> int:
    if left[1].id != right[1].id:
        return -1 if left[1].id < right[1].id else 1
    try:
        return -compare(parse_version(left[1].version), parse_version(right[1].version))
    except ValueError:
        return (right[1].version > left[1].version) - (right[1].version < left[1].version)


class FirstPartyRegistry:
    """Synchronize the packaged tree and switch the active installed version."""

    def __init__(
        self,
        units: UnitOfWorkFactory,
        root: Path | None = None,
    ) -> None:
        self.units = units
        self.root = Path(root) if root is not None else PACKAGED_FIRST_PARTY_ROOT

    def sync(self) -> Record:
        """Insert or refresh packaged bundles without resurrecting a disable.

        A missing first-party root, or an existing root with no manifests, is
        "no information": sync leaves every operator decision untouched.  An
        active version that is present but fails verification also stays
        active; the runtime fails closed instead of silently rolling back.  Only
        an active directory that is actually gone falls back to the newest
        verified enabled version, in the same transaction.
        """
        root = Path(self.root)
        if not root.is_dir():
            return {"inserted": 0, "updated": 0, "unchanged": 0, "skipped": 0}
        entries = first_party_manifests(root)
        if not entries:
            return {"inserted": 0, "updated": 0, "unchanged": 0, "skipped": 0}
        entries.sort(key=cmp_to_key(_compare_entries))
        inserted = 0
        updated = 0
        unchanged = 0
        skipped = 0
        with self.units() as unit:
            current_rows = unit.bundles.list()
            existing = {(str(row["id"]), str(row["version"])): row for row in current_rows}
            rows_by_id: dict[str, list[Record]] = {}
            for row in current_rows:
                rows_by_id.setdefault(str(row["id"]), []).append(row)

            # A foreign active row for an id this scan ships must be resolved by
            # the operator, not silently superseded (the unique active index
            # would otherwise fail mid-transaction with a raw storage error).
            scanned_ids = {manifest.id for _, manifest in entries}
            conflicts = [
                row
                for row in current_rows
                if bool(row.get("active"))
                and row.get("source") != SOURCE_FIRST_PARTY
                and str(row.get("id")) in scanned_ids
            ]
            if conflicts:
                identities = "、".join(sorted({str(row["id"]) for row in conflicts}))
                raise DomainError(
                    "conflict",
                    f"捆绑包 {identities} 的活动版本来自其他来源，无法同步第一方版本。",
                )

            # Verify the whole scan before writing so activation decisions are
            # based on the versions this sync can actually keep active.
            verified: list[tuple[Path, BundleManifest]] = []
            auto_eligible: set[tuple[str, str]] = set()
            for directory, manifest in entries:
                verification = verify_bundle(directory)
                if not verification.ok:
                    LOGGER.warning(
                        "跳过校验未通过的第一方捆绑包 %s %s：%s",
                        manifest.id,
                        manifest.version,
                        "；".join(finding.message for finding in verification.findings[:3]),
                    )
                    skipped += 1
                    continue
                verified.append((directory, manifest))
                # Implicit activation must satisfy the same host-runtime
                # precondition as an explicit activate.
                if not (
                    manifest.backend is not None
                    and manifest.backend.runtime == "host"
                    and manifest.checksums is None
                ):
                    auto_eligible.add((manifest.id, manifest.version))

            # Only a genuinely absent active directory is an orphan.  A present
            # but invalid active version is preserved so the runtime, not sync,
            # decides it is unavailable.
            now = utc_now()
            session = unit.session
            for row in current_rows:
                identity = str(row["id"])
                version = str(row["version"])
                if not (bool(row.get("active")) and row.get("source") == SOURCE_FIRST_PARTY):
                    continue
                source_ref = row.get("source_ref")
                reference = str(source_ref) if isinstance(source_ref, str) else None
                present = first_party_directory(root, identity, version, reference)
                if present is not None:
                    continue
                session.execute(
                    update(InstalledBundleRow)
                    .where(
                        InstalledBundleRow.id == identity,
                        InstalledBundleRow.version == version,
                    )
                    .values(active=False, updated_at=now)
                )
                row["active"] = False

            active_ids = {
                str(row["id"])
                for row in current_rows
                if bool(row.get("active")) and row.get("source") == SOURCE_FIRST_PARTY
            }
            verified_rows: dict[str, list[Record]] = {}
            for directory, manifest in verified:
                key = (manifest.id, manifest.version)
                current = existing.get(key)
                digest = manifest_sha256(directory)
                permissions = manifest.permissions.model_dump(mode="json")
                source_ref = self._source_ref(directory)
                if current is None:
                    same_id = rows_by_id.get(manifest.id, [])
                    enabled = (
                        any(bool(row.get("enabled")) for row in same_id)
                        if same_id
                        else manifest.backend is not None
                    )
                    session.add(
                        InstalledBundleRow(
                            id=manifest.id,
                            version=manifest.version,
                            manifest_sha256=digest,
                            source=SOURCE_FIRST_PARTY,
                            source_ref=source_ref,
                            enabled=enabled,
                            active=False,
                            permissions=permissions,
                            settings={},
                            host_api=manifest.host.api,
                            status="enabled" if enabled else "disabled",
                        )
                    )
                    snapshot: Record = {
                        "id": manifest.id,
                        "version": manifest.version,
                        "source": SOURCE_FIRST_PARTY,
                        "enabled": enabled,
                        "active": False,
                    }
                    existing[key] = snapshot
                    rows_by_id.setdefault(manifest.id, []).append(snapshot)
                    verified_rows.setdefault(manifest.id, []).append(snapshot)
                    inserted += 1
                    continue
                if current.get("source") != SOURCE_FIRST_PARTY:
                    skipped += 1
                    continue
                changed = {
                    "manifest_sha256": digest,
                    "permissions": permissions,
                    "host_api": manifest.host.api,
                    "source_ref": source_ref,
                }
                differences = {
                    key: value for key, value in changed.items() if current.get(key) != value
                }
                if differences:
                    row = session.get(InstalledBundleRow, (manifest.id, manifest.version))
                    if row is None:
                        continue
                    for name, value in differences.items():
                        setattr(row, name, value)
                    row.updated_at = now
                    updated += 1
                else:
                    unchanged += 1
                verified_rows.setdefault(manifest.id, []).append(current)

            # With no active version left, activate exactly one newest
            # version-descending verified enabled row that the runtime would
            # accept.  A present active version (valid or not) always wins.
            for identity, candidates in verified_rows.items():
                if identity in active_ids:
                    continue
                ordered = sorted(candidates, key=cmp_to_key(_version_order))
                target = next(
                    (
                        row
                        for row in ordered
                        if bool(row.get("enabled"))
                        and (identity, str(row["version"])) in auto_eligible
                    ),
                    None,
                )
                if target is None:
                    continue
                session.execute(
                    update(InstalledBundleRow)
                    .where(
                        InstalledBundleRow.id == identity,
                        InstalledBundleRow.version == str(target["version"]),
                        InstalledBundleRow.source == SOURCE_FIRST_PARTY,
                    )
                    .values(enabled=True, active=True, status="enabled", updated_at=now)
                )
                active_ids.add(identity)
        return {
            "inserted": inserted,
            "updated": updated,
            "unchanged": unchanged,
            "skipped": skipped,
        }

    def directory(self, identity: str, version: str) -> Path | None:
        row = self._row(identity, version)
        if row is None:
            return None
        source_ref = row.get("source_ref")
        reference = str(source_ref) if isinstance(source_ref, str) else None
        if row.get("source") == "directory" and reference:
            path = Path(reference)
            return path if path.is_dir() else None
        return first_party_directory(self.root, identity, version, reference)

    def enable(self, identity: str) -> Record:
        """Verify and activate the active or newest version of one bundle."""
        rows = self._rows(identity)
        if not rows:
            raise DomainError("not_found", f"没有找到捆绑包：{identity}")
        target = next((row for row in rows if bool(row.get("active"))), None)
        if target is None:
            target = sorted(
                rows,
                key=cmp_to_key(
                    lambda left, right: _version_order(left, right),
                ),
            )[0]
        return self._activate(identity, str(target["version"]), action="启用捆绑包")

    def disable(self, identity: str) -> Record:
        """Disable and deactivate every version of one bundle."""
        with self.units() as unit:
            if not unit.bundles.versions(identity):
                raise DomainError("not_found", f"没有找到捆绑包：{identity}")
            now = utc_now()
            unit.session.execute(
                update(InstalledBundleRow)
                .where(InstalledBundleRow.id == identity)
                .values(enabled=False, active=False, status="disabled", updated_at=now)
            )
            record_operation(
                unit,
                OperationLogEntry(
                    category="bundle",
                    action="停用捆绑包",
                    target_kind="bundle",
                    target_id=identity,
                    target_name=identity,
                    summary=f"停用捆绑包「{identity}」",
                    detail={"versions": "all"},
                ),
            )
        return {"id": identity, "enabled": False, "active": False}

    def activate(self, identity: str, version: str) -> Record:
        """Verify one version first, then make it the single active row."""
        return self._activate(identity, version, action="激活捆绑包")

    def _activate(self, identity: str, version: str, *, action: str) -> Record:
        rows = self._rows(identity)
        if not rows:
            raise DomainError("not_found", f"没有找到捆绑包：{identity} {version}")
        target = next((row for row in rows if str(row["version"]) == version), None)
        if target is None:
            raise DomainError("not_found", f"没有找到捆绑包：{identity} {version}")
        if target.get("source") != SOURCE_FIRST_PARTY:
            raise DomainError(
                "conflict",
                f"捆绑包 {identity} {version} 来自其他来源，不能激活第一方版本。",
            )
        if any(bool(row.get("active")) and row.get("source") != SOURCE_FIRST_PARTY for row in rows):
            raise DomainError(
                "conflict",
                f"捆绑包 {identity} 的活动版本来自其他来源，不能激活第一方版本。",
            )
        directory = self.directory(identity, version)
        if directory is None:
            raise DomainError(
                "invalid_input",
                f"找不到捆绑包目录，无法激活：{identity} {version}",
            )
        manifest = self._verify(identity, version, directory)
        digest = manifest_sha256(directory)
        permissions = manifest.permissions.model_dump(mode="json")
        source_ref = self._source_ref(directory)
        host_api = manifest.host.api
        now = utc_now()
        with self.units() as unit:
            rows = unit.bundles.versions(identity)
            if any(
                bool(row.get("active")) and row.get("source") != SOURCE_FIRST_PARTY for row in rows
            ):
                raise DomainError(
                    "conflict",
                    f"捆绑包 {identity} 的活动版本来自其他来源，不能激活第一方版本。",
                )
            unit.session.execute(
                update(InstalledBundleRow)
                .where(InstalledBundleRow.id == identity)
                .values(active=False, updated_at=now)
            )
            result = unit.session.execute(
                update(InstalledBundleRow)
                .where(
                    InstalledBundleRow.id == identity,
                    InstalledBundleRow.version == version,
                    InstalledBundleRow.source == SOURCE_FIRST_PARTY,
                )
                .values(
                    active=True,
                    enabled=True,
                    status="enabled",
                    manifest_sha256=digest,
                    permissions=permissions,
                    host_api=host_api,
                    source_ref=source_ref,
                    last_error=None,
                    updated_at=now,
                )
            )
            if getattr(result, "rowcount", None) != 1:
                raise DomainError(
                    "not_found",
                    f"没有找到捆绑包：{identity} {version}",
                )
            record_operation(
                unit,
                OperationLogEntry(
                    category="bundle",
                    action=action,
                    target_kind="bundle",
                    target_id=identity,
                    target_name=manifest.name,
                    summary=f"{action}「{identity} {version}」",
                    detail={"version": version, "manifest_sha256": digest},
                ),
            )
        return {
            "id": identity,
            "version": version,
            "enabled": True,
            "active": True,
            "manifest": manifest.model_dump(mode="json", by_alias=True, exclude_none=True),
        }

    def _manifest(self, identity: str, version: str, directory: Path) -> BundleManifest:
        if not (Path(directory) / MANIFEST_FILENAME).is_file():
            raise DomainError("invalid_input", f"捆绑包缺少清单：{identity} {version}")
        try:
            manifest = load_manifest(directory)
        except ManifestError as exc:
            raise DomainError("invalid_input", f"捆绑包清单无效：{exc}") from exc
        if manifest.id != identity or manifest.version != version:
            raise DomainError(
                "invalid_input",
                f"捆绑包清单身份与登记行不一致：{identity} {version}",
            )
        return manifest

    def _verify(self, identity: str, version: str, directory: Path) -> BundleManifest:
        manifest = self._manifest(identity, version, directory)
        result = verify_bundle(directory)
        if not result.ok:
            messages = "；".join(
                finding.message for finding in result.findings if finding.severity == "error"
            )
            raise DomainError(
                "invalid_input",
                f"捆绑包校验未通过，拒绝激活：{identity} {version}（{messages}）",
            )
        if (
            manifest.backend is not None
            and manifest.backend.runtime == "host"
            and manifest.checksums is None
        ):
            raise DomainError(
                "invalid_input",
                f"宿主运行时捆绑包未声明校验清单，拒绝激活：{identity} {version}",
            )
        return manifest

    def _rows(self, identity: str) -> list[Record]:
        with self.units() as unit:
            return unit.bundles.versions(identity)

    def _row(self, identity: str, version: str) -> Record | None:
        with self.units() as unit:
            return unit.bundles.get(identity, version)

    def _source_ref(self, directory: Path) -> str:
        try:
            return Path(directory).relative_to(self.root).as_posix()
        except ValueError:
            return str(directory)

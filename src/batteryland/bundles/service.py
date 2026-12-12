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
from urllib.parse import quote

from batteryland.bundles.api_version import compare, parse_version
from batteryland.bundles.host import PACKAGED_FIRST_PARTY_ROOT
from batteryland.bundles.manifest import (
    MANIFEST_FILENAME,
    BundleManifest,
    ManifestError,
    load_manifest,
    manifest_sha256,
)
from batteryland.bundles.registry import first_party_directory
from batteryland.bundles.verify import (
    BundleFinding,
    BundleVerification,
    verify_bundle,
)
from batteryland.common.errors import DomainError
from batteryland.db.contracts import Record, UnitOfWorkFactory

ORIGIN_REGISTERED = "registered"
ORIGIN_ON_DISK = "on_disk"
SOURCE_FIRST_PARTY = "first_party"

# Only a packaged first-party root is trusted to provide runtime interface
# modules.  Installed bundles under ``var/bundles`` stay untrusted no matter
# what their manifest says; stage 1 deliberately has no general script loader.
PACKAGED_TRUSTED_UI_ROOT = PACKAGED_FIRST_PARTY_ROOT
BUNDLE_ASSET_PREFIX = "/api/v1/bundles"
_UI_MODULE_MEDIA_TYPES = {".js": "text/javascript", ".mjs": "text/javascript"}
_UI_STYLE_MEDIA_TYPES = {".css": "text/css"}


@dataclass(frozen=True)
class BundleAsset:
    """One declared interface file served by the bundle asset route."""

    content: bytes
    media_type: str


@dataclass
class _TrustedUi:
    manifest: BundleManifest
    files: dict[str, tuple[Path, str]]
    styles: list[str]


@dataclass
class _TrustedBundle:
    manifest: BundleManifest
    directory: Path
    trusted_root: Path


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
    def __init__(
        self,
        units: UnitOfWorkFactory | None,
        root: Path,
        *,
        trusted_ui_root: Path | None = None,
    ) -> None:
        self.units = units
        self.root = Path(root)
        self.trusted_ui_root = (
            Path(trusted_ui_root) if trusted_ui_root is not None else PACKAGED_TRUSTED_UI_ROOT
        )

    def ui_contributions(self) -> Record:
        """Return interface contributions of active, trusted first-party bundles.

        Only registered rows that are both active and enabled can contribute,
        and only when their verified directory lives under the packaged
        first-party root (or the test-injected root), carries a matching
        manifest digest and a declared checksum list.  Backend-less module
        bundles contribute pages, navigation and styles; backend-bearing
        bundles contribute their declared action slots only and never become a
        runtime script loader.
        """
        bundles: builtins.list[Record] = []
        for row in self._registered_rows():
            if not row.get("active") or not row.get("enabled"):
                continue
            trusted = self._trusted_bundle(row)
            if trusted is None:
                continue
            manifest = trusted.manifest
            identity = str(row["id"])
            version = str(row["version"])
            if manifest.backend is not None:
                slots = [
                    {
                        "slot": slot.slot,
                        "action": slot.action,
                        "label": slot.label or slot.action,
                        "kind": slot.kind,
                        "path": slot.path,
                    }
                    for slot in manifest.ui.slots
                ]
                if not slots:
                    continue
                bundles.append(
                    {
                        "id": identity,
                        "version": version,
                        # Slot-only entries report the manifest's own ui mode and
                        # activation: a host-runtime bundle takes effect after a
                        # backend restart even though it carries no page module.
                        "mode": manifest.ui.mode,
                        "activation": manifest.activation,
                        "pages": [],
                        "nav": [],
                        "slots": slots,
                    }
                )
                continue
            ui = self._module_ui(trusted)
            if ui is None:
                continue
            base = f"{BUNDLE_ASSET_PREFIX}/{quote(identity, safe='')}/assets/"
            suffix = f"?version={quote(version, safe='')}"
            styles = [f"{base}{quote(asset, safe='/')}{suffix}" for asset in ui.styles]
            pages: builtins.list[Record] = []
            for page in manifest.ui.pages:
                assert page.file is not None
                pages.append(
                    {
                        "path": page.path,
                        "title": page.title,
                        "icon": page.icon,
                        "url": f"{base}{quote(page.file, safe='/')}{suffix}",
                        "styles": list(styles),
                    }
                )
            bundles.append(
                {
                    "id": identity,
                    "version": version,
                    "mode": "module",
                    "activation": "hot",
                    "pages": pages,
                    "nav": [{"group": item.group, "path": item.path} for item in manifest.ui.nav],
                    # Module bundles do not advertise host action slots.
                    "slots": [],
                }
            )
        bundles.sort(key=lambda item: str(item["id"]))
        return {"bundles": bundles}

    def ui_asset(
        self, identity: str, asset_path: str, version: str | None = None
    ) -> BundleAsset | None:
        """Read one declared JS module or CSS style of a trusted active row."""
        for row in self._registered_rows():
            if row.get("id") != identity or not row.get("active") or not row.get("enabled"):
                continue
            if version is not None and row.get("version") != version:
                continue
            trusted = self._trusted_ui(row)
            if trusted is None:
                continue
            entry = trusted.files.get(asset_path)
            if entry is None:
                return None
            path, media_type = entry
            try:
                content = path.read_bytes()
            except OSError:
                return None
            return BundleAsset(content=content, media_type=media_type)
        return None

    def _trusted_bundle(self, row: Record) -> _TrustedBundle | None:
        identity = str(row.get("id") or "")
        version = str(row.get("version") or "")
        directory = self._registered_directory(row)
        if directory is None:
            return None
        try:
            trusted_root = self.trusted_ui_root.resolve(strict=False)
            bundle_root = directory.resolve(strict=True)
        except OSError:
            return None
        if not bundle_root.is_dir() or not bundle_root.is_relative_to(trusted_root):
            return None
        try:
            manifest = load_manifest(bundle_root)
        except ManifestError:
            return None
        if manifest.id != identity or manifest.version != version:
            return None
        recorded_digest = str(row.get("manifest_sha256") or "")
        if len(recorded_digest) != 64 or any(
            character not in "0123456789abcdef" for character in recorded_digest
        ):
            return None
        try:
            actual_digest = manifest_sha256(bundle_root)
        except OSError:
            return None
        if actual_digest != recorded_digest:
            return None
        # A module is executable same-origin code.  A warning-only verification
        # (no checksum list) is not enough: require a declared, fully checked
        # checksum manifest before advertising or serving any interface file.
        if manifest.checksums is None:
            return None
        try:
            verification = verify_bundle(bundle_root)
        except OSError:
            return None
        if not verification.ok:
            return None
        return _TrustedBundle(
            manifest=manifest,
            directory=bundle_root,
            trusted_root=trusted_root,
        )

    def _trusted_ui(self, row: Record) -> _TrustedUi | None:
        trusted = self._trusted_bundle(row)
        if trusted is None:
            return None
        # Stage 1 pages stay backend-less, hot, module-mode only.  A bundle with
        # backend code must never become a runtime script loader here.
        if trusted.manifest.backend is not None:
            return None
        if trusted.manifest.ui.mode != "module" or trusted.manifest.activation != "hot":
            return None
        return self._module_ui(trusted)

    def _module_ui(self, trusted: _TrustedBundle) -> _TrustedUi | None:
        manifest = trusted.manifest
        if manifest.backend is not None:
            return None
        if manifest.ui.mode != "module" or manifest.activation != "hot":
            return None
        bundle_root = trusted.directory
        trusted_root = trusted.trusted_root
        files: dict[str, tuple[Path, str]] = {}
        styles: builtins.list[str] = []
        for page in manifest.ui.pages:
            if page.file is None:
                return None
            entry = self._trusted_ui_file(
                bundle_root, trusted_root, page.file, _UI_MODULE_MEDIA_TYPES
            )
            if entry is None:
                return None
            files[page.file] = entry
        for asset in manifest.ui.assets:
            entry = self._trusted_ui_file(bundle_root, trusted_root, asset, _UI_STYLE_MEDIA_TYPES)
            if entry is None:
                return None
            files[asset] = entry
            styles.append(asset)
        return _TrustedUi(manifest=manifest, files=files, styles=styles)

    @staticmethod
    def _trusted_ui_file(
        bundle_root: Path,
        trusted_root: Path,
        relative: str,
        media_types: dict[str, str],
    ) -> tuple[Path, str] | None:
        if not relative or relative.startswith("/") or "\\" in relative or "\x00" in relative:
            return None
        path = Path(relative)
        if ".." in path.parts:
            return None
        media_type = media_types.get(path.suffix.lower())
        if media_type is None:
            return None
        try:
            resolved = (bundle_root / path).resolve(strict=True)
        except OSError:
            return None
        if not resolved.is_file():
            return None
        if not resolved.is_relative_to(bundle_root) or not resolved.is_relative_to(trusted_root):
            return None
        return resolved, media_type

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
        source_ref = row.get("source_ref")
        if row.get("source") == SOURCE_FIRST_PARTY:
            # A first-party row is package data; a same-named directory under
            # the data directory must never shadow the verified packaged tree
            # and silently drop its catalog contributions.
            reference = str(source_ref) if isinstance(source_ref, str) else None
            return first_party_directory(
                self.trusted_ui_root,
                str(row.get("id") or ""),
                str(row.get("version") or ""),
                reference,
            )
        standard = self.root / row["id"] / row["version"]
        if standard.is_dir():
            return standard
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

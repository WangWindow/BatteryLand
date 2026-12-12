"""Read-only verification for an on-disk bundle directory.

Nothing in this module imports, installs, enables or executes bundle code.  It
reads the manifest, resolves the files the manifest names, checks the optional
checksum list and applies the semantic rules the JSON Schema cannot express.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import Literal

from pydantic import BaseModel

from batteryland.bundles.api_version import HOST_API_VERSION, version_matches
from batteryland.bundles.manifest import (
    MANIFEST_FILENAME,
    BundleManifest,
    ManifestError,
    load_manifest,
)

KNOWN_UI_SLOTS = frozenset(
    {
        "experiment.detail.actions",
        "data.overview.actions",
        "weights.detail.actions",
        "analysis.page",
    }
)

_UI_PROTOCOL = {"declarative": "declarative-1", "module": "module-1"}
_CHECKSUM_IGNORED_DIRECTORIES = frozenset({"__pycache__"})


class BundleFinding(BaseModel):
    severity: Literal["error", "warning"]
    message: str


class BundleVerification(BaseModel):
    ok: bool
    findings: list[BundleFinding]


class _Findings:
    def __init__(self) -> None:
        self.items: list[BundleFinding] = []

    def error(self, message: str) -> None:
        self.items.append(BundleFinding(severity="error", message=message))

    def warning(self, message: str) -> None:
        self.items.append(BundleFinding(severity="warning", message=message))

    def result(self) -> BundleVerification:
        return BundleVerification(
            ok=not any(finding.severity == "error" for finding in self.items),
            findings=list(self.items),
        )


def _safe_file(directory: Path, relative: str, findings: _Findings, purpose: str) -> Path | None:
    path = Path(relative)
    if path.is_absolute() or ".." in path.parts or "\\" in relative:
        findings.error(f"{purpose}必须是捆绑包内的相对路径：{relative}")
        return None
    candidate = directory / path
    if candidate.is_symlink():
        findings.error(f"{purpose}不能是符号链接：{relative}")
        return None
    if not candidate.is_file():
        findings.error(f"引用的文件不存在：{relative}（{purpose}）")
        return None
    try:
        resolved = candidate.resolve(strict=True)
        root = directory.resolve(strict=True)
    except OSError:
        findings.error(f"引用的文件无法解析：{relative}（{purpose}）")
        return None
    if not resolved.is_relative_to(root):
        findings.error(f"{purpose}解析后不在捆绑包目录内：{relative}")
        return None
    return candidate


def _check_checksums(
    directory: Path,
    manifest: BundleManifest,
    findings: _Findings,
) -> None:
    declared = manifest.checksums
    if declared is None:
        findings.warning("未提供校验清单，只校验清单结构与引用文件。")
        return
    path = _safe_file(directory, declared, findings, "校验清单")
    if path is None:
        return
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        findings.error(f"校验清单不是有效的 JSON：{declared}（{exc}）")
        return
    if not isinstance(payload, dict):
        findings.error(f"校验清单必须是文件路径到 SHA-256 的对象：{declared}")
        return
    covered: set[str] = set()
    for relative, digest in payload.items():
        if not isinstance(relative, str) or not isinstance(digest, str):
            findings.error(f"校验清单的键和值都必须是字符串：{declared}")
            continue
        covered.add(relative)
        target = _safe_file(directory, relative, findings, "校验清单条目")
        if target is None:
            continue
        if len(digest) != 64 or any(character not in "0123456789abcdef" for character in digest):
            findings.error(f"校验清单中的摘要格式无效：{relative}")
            continue
        actual = hashlib.sha256(target.read_bytes()).hexdigest()
        if actual != digest:
            findings.error(f"文件摘要不匹配：{relative}")

    ignored = {declared, manifest.signature, None}
    uncovered: list[str] = []
    for candidate in sorted(directory.rglob("*")):
        if not candidate.is_file():
            continue
        relative_path = candidate.relative_to(directory)
        if any(part in _CHECKSUM_IGNORED_DIRECTORIES for part in relative_path.parts):
            continue
        if relative_path.suffix == ".pyc":
            continue
        relative = relative_path.as_posix()
        if relative in ignored:
            continue
        if relative not in covered:
            uncovered.append(relative)
    if uncovered:
        shown = "、".join(uncovered[:5])
        suffix = f" 等 {len(uncovered)} 个文件" if len(uncovered) > 5 else ""
        findings.error(f"校验清单未覆盖文件：{shown}{suffix}")


def _check_ui(manifest: BundleManifest, findings: _Findings) -> None:
    ui = manifest.ui
    permissions = manifest.permissions
    used = list(permissions.ui_slots) + [slot.slot for slot in ui.slots]
    unknown = sorted({slot for slot in used if slot not in KNOWN_UI_SLOTS})
    for slot in unknown:
        findings.error(f"未知的界面插槽：{slot}")
    declared = set(permissions.ui_slots)
    for slot in ui.slots:
        if slot.slot not in declared:
            findings.error(f"使用了未在 permissions.ui_slots 中声明的插槽：{slot.slot}")
        if slot.kind == "download":
            if slot.path is None or not slot.path.startswith("/"):
                findings.error(f"下载插槽的 path 必须以 / 开头：{slot.slot}")
            elif any(character.isspace() for character in slot.path):
                findings.error(f"下载插槽的 path 不能包含空白字符：{slot.slot}")
    if ui.mode == "none" and (ui.pages or ui.nav or ui.slots or ui.assets):
        findings.error("ui.mode 为 none 时不能声明页面、导航、插槽或资源。")
    if ui.mode != "none":
        expected_protocol = _UI_PROTOCOL[ui.mode]
        if manifest.host.ui is None:
            findings.error(f"ui.mode 为 {ui.mode} 时必须在 host.ui 声明 {expected_protocol}。")
        elif manifest.host.ui != expected_protocol:
            findings.error(
                f"host.ui 为 {manifest.host.ui}，与 ui.mode={ui.mode} 要求的 {expected_protocol} 不一致。"
            )
    elif manifest.host.ui is not None:
        findings.error("ui.mode 为 none 时不能声明 host.ui。")
    if ui.mode == "module":
        for page in ui.pages:
            if page.file is None:
                findings.error(f"自带界面的页面缺少 file：{page.path}")
    elif ui.mode == "declarative":
        for page in ui.pages:
            if page.file is not None:
                findings.error(f"声明式页面不能声明 file：{page.path}")


def _expected_activation(manifest: BundleManifest) -> str:
    if manifest.backend is not None and manifest.backend.runtime == "host":
        return "build" if manifest.ui.mode == "module" else "reload"
    return "hot"


def _check_activation(manifest: BundleManifest, findings: _Findings) -> None:
    runtime = manifest.backend.runtime if manifest.backend is not None else "none"
    expected = _expected_activation(manifest)
    if manifest.activation != expected:
        findings.error(
            f"activation 声明为 {manifest.activation}，但 runtime={runtime}、"
            f"ui.mode={manifest.ui.mode} 推导为 {expected}。"
        )


def verify_bundle(directory: Path, host_api: str = HOST_API_VERSION) -> BundleVerification:
    """Verify one directory without executing any of its code."""
    root = Path(directory)
    findings = _Findings()
    manifest_path = root / MANIFEST_FILENAME
    if manifest_path.is_symlink():
        findings.error(f"{MANIFEST_FILENAME}不能是符号链接")
        return findings.result()
    try:
        manifest = load_manifest(root)
    except ManifestError as exc:
        findings.error(str(exc))
        return findings.result()

    try:
        supported = version_matches(host_api, manifest.host.api)
    except ValueError as exc:
        findings.error(f"host.api 范围无效：{exc}")
    else:
        if not supported:
            findings.error(f"需要宿主 API {manifest.host.api}，当前为 {host_api}。")

    if manifest.backend is not None:
        entry = manifest.backend.entry.split(":", 1)[0]
        _safe_file(root, entry, findings, "入口文件")
        if manifest.backend.settings_schema is not None:
            _safe_file(root, manifest.backend.settings_schema, findings, "设置 schema")
        if manifest.backend.wheelhouse is not None:
            wheelhouse = root / manifest.backend.wheelhouse
            if not wheelhouse.is_dir():
                findings.error(f"引用的目录不存在：{manifest.backend.wheelhouse}（wheelhouse）")
        for route in manifest.backend.routes:
            if route.openapi is not None:
                _safe_file(root, route.openapi, findings, "路由 OpenAPI 描述")
    for page in manifest.ui.pages:
        if page.file is not None:
            _safe_file(root, page.file, findings, "页面文件")
    for asset in manifest.ui.assets:
        _safe_file(root, asset, findings, "界面资源")
    if manifest.signature is not None:
        _safe_file(root, manifest.signature, findings, "签名文件")

    _check_checksums(root, manifest, findings)
    _check_ui(manifest, findings)
    _check_activation(manifest, findings)
    return findings.result()

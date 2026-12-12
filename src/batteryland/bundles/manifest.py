"""Pydantic models for the frozen bundle manifest v1.

The JSON Schema in ``docs/schemas/bundle-manifest-v1.json`` is the contract;
these models mirror its fields and reject unknown keys.  ``load_manifest``
never imports or executes bundle code.
"""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path, PurePosixPath
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator

from batteryland.bundles.api_version import is_strict_semver, validate_range

MANIFEST_FILENAME = "manifest.json"

ID_PATTERN = re.compile(r"^[a-z0-9]+(?:\.[a-z0-9][a-z0-9-]*)+$")
ENTRY_PATTERN = re.compile(r"^[A-Za-z_][A-Za-z0-9_./]*:[A-Za-z_][A-Za-z0-9_.]*$")
KIND_PATTERN = re.compile(r"^[a-z][a-z0-9_]*$")
ACTION_PATTERN = re.compile(r"^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$")
ROOT_FILE_PATTERN = re.compile(r"^[A-Za-z0-9._-]+$")


class ManifestError(ValueError):
    """A manifest cannot be read or does not match the frozen v1 contract."""


class _ManifestModel(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


def _relative_path(value: str, field: str) -> str:
    if not value or value.startswith("/") or "\\" in value:
        raise ValueError(f"{field} 必须是捆绑包内的相对路径")
    parts = PurePosixPath(value).parts
    if ".." in parts or "." in parts:
        raise ValueError(f"{field} 不能包含 . 或 .. 路径段")
    return value


def _root_file_name(value: str, field: str) -> str:
    if not ROOT_FILE_PATTERN.fullmatch(value) or value in {".", ".."}:
        raise ValueError(f"{field} 必须是捆绑包根目录下的文件名")
    return value


class BundleHost(_ManifestModel):
    api: str
    python: str
    ui: Literal["declarative-1", "module-1"] | None = None

    @field_validator("api", "python")
    @classmethod
    def _range(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("宿主版本范围不能为空")
        validate_range(value)
        return value


class BundleRequirement(_ManifestModel):
    id: str
    version: str
    optional: bool = False

    @field_validator("id")
    @classmethod
    def _id(cls, value: str) -> str:
        if not ID_PATTERN.fullmatch(value):
            raise ValueError("id 必须是点分的小写标识符，例如 batteryland.training")
        return value

    @field_validator("version")
    @classmethod
    def _range(cls, value: str) -> str:
        validate_range(value)
        return value


class BundlePermissions(_ManifestModel):
    data_roots: list[Literal["read"]]
    network: list[str]
    gpu: bool
    subprocess: bool
    storage_mb: Annotated[int, Field(ge=0)]
    ui_slots: list[str]

    @field_validator("network")
    @classmethod
    def _hosts(cls, values: list[str]) -> list[str]:
        for value in values:
            if not value.strip() or any(character.isspace() for character in value):
                raise ValueError("network 只能列出不含空白字符的主机名")
        return values


class BundleRoute(_ManifestModel):
    prefix: str
    openapi: str | None = None

    @field_validator("prefix")
    @classmethod
    def _prefix(cls, value: str) -> str:
        if not value.startswith("/") or any(character.isspace() for character in value):
            raise ValueError("路由 prefix 必须以 / 开头且不能包含空白字符")
        return value

    @field_validator("openapi")
    @classmethod
    def _path(cls, value: str | None) -> str | None:
        return None if value is None else _relative_path(value, "openapi")


class BundleJob(_ManifestModel):
    kind: str
    device: Literal["cpu", "gpu"] | None = None
    timeout_seconds: Annotated[int, Field(ge=1)] | None = None

    @field_validator("kind")
    @classmethod
    def _kind(cls, value: str) -> str:
        if not KIND_PATTERN.fullmatch(value):
            raise ValueError("作业 kind 必须是小写字母、数字和下划线")
        return value


class BundleAnalysisKind(_ManifestModel):
    kind: str
    title: str

    @field_validator("kind")
    @classmethod
    def _kind(cls, value: str) -> str:
        if not KIND_PATTERN.fullmatch(value):
            raise ValueError("分析 kind 必须是小写字母、数字和下划线")
        return value

    @field_validator("title")
    @classmethod
    def _title(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("分析标题不能为空")
        return value


class BundleBackend(_ManifestModel):
    runtime: Literal["host", "bundle-env", "training"]
    entry: str
    requirements: list[str] = Field(default_factory=list)
    wheelhouse: str | None = None
    routes: list[BundleRoute] = Field(default_factory=list)
    jobs: list[BundleJob] = Field(default_factory=list)
    analysis_kinds: list[BundleAnalysisKind] = Field(default_factory=list)
    settings_schema: str | None = None

    @field_validator("entry")
    @classmethod
    def _entry(cls, value: str) -> str:
        if not ENTRY_PATTERN.fullmatch(value):
            raise ValueError("entry 必须是 module:factory 形式")
        return value

    @field_validator("requirements")
    @classmethod
    def _requirements(cls, values: list[str]) -> list[str]:
        for value in values:
            if not value.strip():
                raise ValueError("requirements 不能包含空项")
        return values

    @field_validator("wheelhouse")
    @classmethod
    def _wheelhouse(cls, value: str | None) -> str | None:
        return None if value is None else _relative_path(value, "wheelhouse")

    @field_validator("settings_schema")
    @classmethod
    def _settings(cls, value: str | None) -> str | None:
        return None if value is None else _relative_path(value, "settings_schema")


class BundlePage(_ManifestModel):
    path: str
    title: str
    icon: str | None = None
    file: str | None = None

    @field_validator("path")
    @classmethod
    def _path(cls, value: str) -> str:
        if not value.startswith("/") or any(character.isspace() for character in value):
            raise ValueError("页面 path 必须以 / 开头且不能包含空白字符")
        return value

    @field_validator("title")
    @classmethod
    def _title(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("页面标题不能为空")
        return value

    @field_validator("icon")
    @classmethod
    def _icon(cls, value: str | None) -> str | None:
        if value is not None and not re.fullmatch(r"[A-Z][A-Za-z0-9]*", value):
            raise ValueError("icon 必须是 lucide 组件名")
        return value

    @field_validator("file")
    @classmethod
    def _file(cls, value: str | None) -> str | None:
        return None if value is None else _relative_path(value, "页面 file")


class BundleNav(_ManifestModel):
    group: str
    path: str

    @field_validator("group")
    @classmethod
    def _group(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("导航分组不能为空")
        return value

    @field_validator("path")
    @classmethod
    def _path(cls, value: str) -> str:
        if not value.startswith("/") or any(character.isspace() for character in value):
            raise ValueError("导航 path 必须以 / 开头且不能包含空白字符")
        return value


class BundleSlot(_ManifestModel):
    slot: str
    action: str
    label: str | None = None
    kind: Literal["download"] | None = None
    path: str | None = None

    @field_validator("action")
    @classmethod
    def _action(cls, value: str) -> str:
        if not ACTION_PATTERN.fullmatch(value):
            raise ValueError("插槽 action 必须是小写动作名")
        return value

    @field_validator("label")
    @classmethod
    def _label(cls, value: str | None) -> str | None:
        if value is not None and not value.strip():
            raise ValueError("插槽 label 不能为空")
        return value

    @model_validator(mode="after")
    def _download_path(self) -> BundleSlot:
        if self.kind == "download":
            if self.path is None:
                raise ValueError("下载插槽必须声明以 / 开头的 path")
            if not self.path.startswith("/") or any(character.isspace() for character in self.path):
                raise ValueError("下载插槽的 path 必须以 / 开头且不能包含空白字符")
        elif self.path is not None:
            raise ValueError("只有下载插槽可以声明 path")
        return self


class BundleUi(_ManifestModel):
    mode: Literal["declarative", "module", "none"]
    pages: list[BundlePage] = Field(default_factory=list)
    nav: list[BundleNav] = Field(default_factory=list)
    slots: list[BundleSlot] = Field(default_factory=list)
    assets: list[str] = Field(default_factory=list)

    @field_validator("assets")
    @classmethod
    def _assets(cls, values: list[str]) -> list[str]:
        return [_relative_path(value, "资源") for value in values]


class BundleManifest(_ManifestModel):
    schema_version: Literal[1] = Field(alias="schema")
    id: str
    name: str
    version: str
    description: str
    author: str
    license: str
    host: BundleHost
    kind: Literal["capability", "pack"]
    requires: list[BundleRequirement] = Field(default_factory=list)
    permissions: BundlePermissions
    backend: BundleBackend | None = None
    ui: BundleUi
    activation: Literal["hot", "reload", "build"]
    checksums: str | None = None
    signature: str | None = None

    @field_validator("id")
    @classmethod
    def _id(cls, value: str) -> str:
        if not ID_PATTERN.fullmatch(value):
            raise ValueError("id 必须是点分的小写标识符，例如 batteryland.visualization")
        return value

    @field_validator("name", "author", "license")
    @classmethod
    def _text(cls, value: str, info: object) -> str:
        if not value.strip():
            field = getattr(info, "field_name", "字段")
            raise ValueError(f"{field} 不能为空")
        return value

    @field_validator("version")
    @classmethod
    def _version(cls, value: str) -> str:
        if not is_strict_semver(value):
            raise ValueError(f"version 必须是严格的语义化版本：{value}")
        return value

    @field_validator("checksums", "signature")
    @classmethod
    def _root_file(cls, value: str | None) -> str | None:
        return None if value is None else _root_file_name(value, "校验文件")

    @model_validator(mode="after")
    def _unique_requires(self) -> BundleManifest:
        seen: set[str] = set()
        for requirement in self.requires:
            if requirement.id in seen:
                raise ValueError(f"requires 中重复声明了依赖：{requirement.id}")
            seen.add(requirement.id)
        return self


def manifest_sha256(directory: Path) -> str:
    """Digest of the raw manifest file, used to bind installed versions."""
    return hashlib.sha256((Path(directory) / MANIFEST_FILENAME).read_bytes()).hexdigest()


_PYDANTIC_MESSAGES = {
    "missing": "缺少必填字段",
    "extra_forbidden": "不允许的字段",
    "string_type": "应为字符串",
    "int_type": "应为整数",
    "integer_type": "应为整数",
    "bool_type": "应为布尔值",
    "boolean_type": "应为布尔值",
    "list_type": "应为数组",
    "dict_type": "应为对象",
    "literal_error": "取值不在允许范围",
    "enum": "取值不在允许范围",
    "greater_than_equal": "取值小于允许的最小值",
    "string_too_short": "不能为空",
    "string_pattern_mismatch": "格式不符合要求",
}


def _validation_message(error: ValidationError) -> str:
    parts: list[str] = []
    for item in error.errors():
        location = ".".join(str(part) for part in item["loc"])
        kind = str(item["type"])
        if kind == "value_error":
            context = item.get("ctx") or {}
            detail = str(context.get("error") or item["msg"]).removeprefix("Value error, ")
        else:
            detail = _PYDANTIC_MESSAGES.get(kind, item["msg"])
        parts.append(f"{location}：{detail}" if location else detail)
    return "；".join(parts)


def load_manifest(directory: Path) -> BundleManifest:
    """Read and validate ``manifest.json`` without importing bundle code."""
    path = Path(directory) / MANIFEST_FILENAME
    if not path.is_file():
        raise ManifestError(f"找不到清单文件：{MANIFEST_FILENAME}")
    try:
        text = path.read_text(encoding="utf-8")
    except OSError as exc:
        raise ManifestError(f"无法读取清单文件：{exc}") from exc
    try:
        payload = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ManifestError(f"清单不是有效的 JSON：第 {exc.lineno} 行第 {exc.colno} 列") from exc
    if not isinstance(payload, dict):
        raise ManifestError("清单根节点必须是对象")
    try:
        return BundleManifest.model_validate(payload)
    except ValidationError as exc:
        raise ManifestError(f"清单格式无效：{_validation_message(exc)}") from exc

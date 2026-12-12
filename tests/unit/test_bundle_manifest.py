import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from batteryland.bundles.manifest import (
    BundleManifest,
    ManifestError,
    load_manifest,
)

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "bundles" / "hello"
SCHEMA = Path(__file__).resolve().parents[2] / "docs" / "schemas" / "bundle-manifest-v1.json"


def manifest_payload() -> dict:
    return json.loads((FIXTURE / "manifest.json").read_text(encoding="utf-8"))


def write_manifest(directory: Path, mutate) -> None:
    payload = manifest_payload()
    mutate(payload)
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "manifest.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def test_the_complete_example_loads_field_for_field() -> None:
    manifest = load_manifest(FIXTURE)

    assert manifest.schema_version == 1
    assert manifest.id == "batteryland.hello"
    assert manifest.host.api == ">=1.0 <2.0"
    assert manifest.requires[0].optional is True
    assert manifest.permissions.ui_slots == ["analysis.page"]
    assert manifest.backend is not None
    assert manifest.backend.entry == "backend/entry.py:register"
    assert manifest.ui.pages[0].path == "/hello"
    assert manifest.activation == "hot"
    assert manifest.checksums == "checksums.json"


@pytest.mark.parametrize(
    ("mutate", "message"),
    [
        (lambda value: value.update(schema=2), "schema"),
        (lambda value: value.update(id="BatteryLand"), "id"),
        (lambda value: value.update(id="nodots"), "id"),
        (lambda value: value.update(version="1.0"), "version"),
        (lambda value: value.update(version="01.0.0"), "version"),
        (lambda value: value.update(unexpected=True), "不允许的字段"),
        (lambda value: value.pop("host"), "缺少必填字段"),
        (lambda value: value["host"].update(api=">=1.x"), "host.api"),
        (lambda value: value["backend"].update(entry="backend/entry.py"), "entry"),
        (lambda value: value["ui"]["assets"].append("/absolute.css"), "相对路径"),
        (
            lambda value: value["requires"].append(
                {"id": "batteryland.training", "version": ">=2.0"}
            ),
            "重复声明",
        ),
    ],
)
def test_invalid_manifests_are_rejected_with_chinese_messages(
    tmp_path: Path, mutate, message: str
) -> None:
    write_manifest(tmp_path, mutate)

    with pytest.raises(ManifestError) as failure:
        load_manifest(tmp_path)

    assert "清单" in str(failure.value)
    assert message in str(failure.value)


def test_missing_and_malformed_files_report_chinese_errors(tmp_path: Path) -> None:
    with pytest.raises(ManifestError, match="找不到清单文件"):
        load_manifest(tmp_path)

    (tmp_path / "manifest.json").write_text("{not json", encoding="utf-8")
    with pytest.raises(ManifestError, match="不是有效的 JSON"):
        load_manifest(tmp_path)


def _walk(root: dict, node: dict, path: str, found: dict[str, tuple[set[str], set[str]]]) -> None:
    if "$ref" in node:
        target = root
        for key in node["$ref"].removeprefix("#/").split("/"):
            target = target[key]
        _walk(root, target, path, found)
        return
    if "anyOf" in node:
        for branch in node["anyOf"]:
            _walk(root, branch, path, found)
        return
    if "properties" in node:
        found[path] = (set(node["properties"]), set(node.get("required", [])))
        for name, child in node["properties"].items():
            _walk(root, child, f"{path}.{name}", found)
    if "items" in node:
        _walk(root, node["items"], f"{path}[]", found)


def _shape(schema: dict) -> dict[str, tuple[set[str], set[str]]]:
    found: dict[str, tuple[set[str], set[str]]] = {}
    _walk(schema, schema, "$", found)
    return found


def test_json_schema_and_pydantic_model_have_the_same_structure() -> None:
    document = json.loads(SCHEMA.read_text(encoding="utf-8"))
    assert document["$schema"] == "https://json-schema.org/draft/2020-12/schema"
    model = BundleManifest.model_json_schema(by_alias=True)

    assert _shape(document) == _shape(model)


def test_schema_lists_exactly_the_known_ui_slots() -> None:
    from batteryland.bundles.verify import KNOWN_UI_SLOTS

    document = json.loads(SCHEMA.read_text(encoding="utf-8"))
    permissions = document["$defs"]["Permissions"]["properties"]["ui_slots"]
    assert set(permissions["items"]["enum"]) == KNOWN_UI_SLOTS
    slots = document["$defs"]["Slot"]["properties"]["slot"]
    assert set(slots["enum"]) == KNOWN_UI_SLOTS


def test_pydantic_rejects_unknown_top_level_fields() -> None:
    payload = manifest_payload() | {"extra": 1}
    with pytest.raises(ValidationError):
        BundleManifest.model_validate(payload)


def test_slots_accept_label_kind_and_download_path() -> None:
    payload = manifest_payload()
    payload["permissions"]["ui_slots"] = ["experiment.detail.actions"]
    payload["ui"]["slots"] = [
        {
            "slot": "experiment.detail.actions",
            "action": "export-onnx",
            "label": "导出 ONNX 模型",
            "kind": "download",
            "path": "/experiments/{experiment_id}/export?precision=fp32",
        }
    ]

    manifest = BundleManifest.model_validate(payload)

    slot = manifest.ui.slots[0]
    assert slot.label == "导出 ONNX 模型"
    assert slot.kind == "download"
    assert slot.path is not None
    assert slot.path.startswith("/experiments/")


@pytest.mark.parametrize(
    ("slot", "message"),
    [
        (
            {
                "slot": "experiment.detail.actions",
                "action": "export-onnx",
                "kind": "download",
            },
            "path",
        ),
        (
            {
                "slot": "experiment.detail.actions",
                "action": "export-onnx",
                "kind": "download",
                "path": "experiments/export",
            },
            "/ 开头",
        ),
        (
            {
                "slot": "experiment.detail.actions",
                "action": "export-onnx",
                "path": "/experiments/export",
            },
            "只有下载插槽",
        ),
    ],
)
def test_download_slots_require_a_host_absolute_path(slot: dict, message: str) -> None:
    payload = manifest_payload()
    payload["permissions"]["ui_slots"] = ["experiment.detail.actions"]
    payload["ui"]["slots"] = [slot]

    with pytest.raises(ValidationError, match=message):
        BundleManifest.model_validate(payload)

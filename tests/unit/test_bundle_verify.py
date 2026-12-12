import hashlib
import json
import shutil
from collections.abc import Callable
from pathlib import Path

from batteryland.bundles.verify import KNOWN_UI_SLOTS, verify_bundle

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "bundles" / "hello"


def checksums(root: Path) -> None:
    payload = {
        path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(root.rglob("*"))
        if path.is_file() and path.name != "checksums.json" and "__pycache__" not in path.parts
    }
    (root / "checksums.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")


def bundle(
    tmp_path: Path,
    mutate: Callable[[dict], None] | None = None,
) -> Path:
    root = tmp_path / "bundle"
    shutil.copytree(FIXTURE, root)
    if mutate is not None:
        path = root / "manifest.json"
        payload = json.loads(path.read_text(encoding="utf-8"))
        mutate(payload)
        path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    if (root / "manifest.json").exists() and "checksums" in json.loads(
        (root / "manifest.json").read_text(encoding="utf-8")
    ):
        checksums(root)
    return root


def messages(result) -> list[str]:
    return [finding.message for finding in result.findings]


def test_the_complete_example_passes_without_findings() -> None:
    result = verify_bundle(FIXTURE)

    assert result.ok is True
    assert result.findings == []


def test_manifest_parse_errors_are_reported_as_errors(tmp_path: Path) -> None:
    root = tmp_path / "bundle"
    root.mkdir()
    (root / "manifest.json").write_text("{broken", encoding="utf-8")

    result = verify_bundle(root)

    assert result.ok is False
    assert "不是有效的 JSON" in messages(result)[0]


def test_host_range_mismatch_is_an_error(tmp_path: Path) -> None:
    root = bundle(tmp_path, lambda value: value["host"].update(api=">=2.0 <3.0"))

    result = verify_bundle(root, host_api="1.0.0")

    assert result.ok is False
    assert any("需要宿主 API" in message for message in messages(result))


def test_missing_referenced_files_are_errors(tmp_path: Path) -> None:
    root = bundle(tmp_path)
    (root / "backend/entry.py").unlink()
    (root / "schemas/settings.json").unlink()
    (root / "schemas/routes.json").unlink()

    result = verify_bundle(root)

    assert result.ok is False
    found = "\n".join(messages(result))
    assert "引用的文件不存在：backend/entry.py（入口文件）" in found
    assert "引用的文件不存在：schemas/settings.json（设置 schema）" in found
    assert "引用的文件不存在：schemas/routes.json（路由 OpenAPI 描述）" in found


def test_missing_page_file_empty_and_wheelhouse_are_errors(tmp_path: Path) -> None:
    def mutate(value: dict) -> None:
        value["host"]["ui"] = "module-1"
        value["ui"]["mode"] = "module"
        value["ui"]["pages"] = [{"path": "/hello", "title": "页面", "file": "ui/page.js"}]
        value["ui"]["assets"] = ["ui/missing.css"]
        value["backend"]["wheelhouse"] = "wheels"

    root = bundle(tmp_path, mutate)
    result = verify_bundle(root)

    found = "\n".join(messages(result))
    assert "引用的文件不存在：ui/page.js（页面文件）" in found
    assert "引用的文件不存在：ui/missing.css（界面资源）" in found
    assert "引用的目录不存在：wheels（wheelhouse）" in found


def test_signature_declaration_must_exist(tmp_path: Path) -> None:
    root = bundle(tmp_path, lambda value: value.update(signature="signature.json"))

    result = verify_bundle(root)

    assert any("signature.json（签名文件）" in message for message in messages(result))


def test_checksum_mismatch_and_invalid_digest_are_errors(tmp_path: Path) -> None:
    root = bundle(tmp_path)
    (root / "backend/entry.py").write_text("changed\n", encoding="utf-8")
    payload = json.loads((root / "checksums.json").read_text(encoding="utf-8"))
    payload["schemas/settings.json"] = "abc"
    (root / "checksums.json").write_text(json.dumps(payload), encoding="utf-8")

    result = verify_bundle(root)

    found = "\n".join(messages(result))
    assert "文件摘要不匹配：backend/entry.py" in found
    assert "校验清单中的摘要格式无效：schemas/settings.json" in found


def test_checksum_list_must_cover_every_file(tmp_path: Path) -> None:
    root = bundle(tmp_path)
    (root / "notes.txt").write_text("unlisted", encoding="utf-8")

    result = verify_bundle(root)

    assert any("校验清单未覆盖文件：notes.txt" in message for message in messages(result))


def test_declared_checksum_file_must_exist(tmp_path: Path) -> None:
    root = bundle(tmp_path, lambda value: value.update(checksums="digests.json"))
    (root / "checksums.json").unlink()

    result = verify_bundle(root)

    assert any("digests.json（校验清单）" in message for message in messages(result))


def test_missing_checksums_is_only_a_warning(tmp_path: Path) -> None:
    def mutate(value: dict) -> None:
        value.pop("checksums")

    root = bundle(tmp_path, mutate)
    (root / "checksums.json").unlink()

    result = verify_bundle(root)

    assert result.ok is True
    assert messages(result) == ["未提供校验清单，只校验清单结构与引用文件。"]


def test_unknown_slots_and_undeclared_slots_are_errors(tmp_path: Path) -> None:
    def mutate(value: dict) -> None:
        value["permissions"]["ui_slots"] = ["unknown.slot"]
        value["ui"]["slots"] = [
            {"slot": "unknown.slot", "action": "unknown-action"},
            {"slot": "analysis.page", "action": "hello-report"},
        ]

    root = bundle(tmp_path, mutate)
    result = verify_bundle(root)

    found = "\n".join(messages(result))
    assert "未知的界面插槽：unknown.slot" in found
    assert "使用了未在 permissions.ui_slots 中声明的插槽：analysis.page" in found


def test_ui_mode_and_protocol_must_agree(tmp_path: Path) -> None:
    root = bundle(tmp_path, lambda value: value["host"].update(ui="module-1"))

    result = verify_bundle(root)

    assert any(
        "与 ui.mode=declarative 要求的 declarative-1 不一致" in message
        for message in messages(result)
    )


def test_none_mode_must_not_declare_ui(tmp_path: Path) -> None:
    def mutate(value: dict) -> None:
        value["host"].pop("ui")
        value["ui"]["mode"] = "none"

    root = bundle(tmp_path, mutate)
    result = verify_bundle(root)

    assert any("ui.mode 为 none 时不能声明页面" in message for message in messages(result))


def test_declarative_pages_must_not_declare_files(tmp_path: Path) -> None:
    def mutate(value: dict) -> None:
        value["ui"]["pages"][0]["file"] = "ui/page.js"

    root = bundle(tmp_path, mutate)
    result = verify_bundle(root)

    assert any("声明式页面不能声明 file" in message for message in messages(result))


def test_activation_must_match_runtime_and_ui_mode(tmp_path: Path) -> None:
    root = bundle(tmp_path, lambda value: value.update(activation="reload"))

    result = verify_bundle(root)

    assert any(
        "activation 声明为 reload，但 runtime=bundle-env、ui.mode=declarative 推导为 hot" in message
        for message in messages(result)
    )


def test_known_slots_are_the_single_source() -> None:
    assert KNOWN_UI_SLOTS == frozenset(
        {
            "experiment.detail.actions",
            "data.overview.actions",
            "weights.detail.actions",
            "analysis.page",
        }
    )


def test_download_slots_are_verified_and_checked_for_a_host_path(tmp_path: Path) -> None:
    def valid(value: dict) -> None:
        value["permissions"]["ui_slots"] = ["experiment.detail.actions"]
        value["ui"]["slots"] = [
            {
                "slot": "experiment.detail.actions",
                "action": "export-onnx",
                "label": "导出 ONNX 模型",
                "kind": "download",
                "path": "/experiments/{experiment_id}/export?precision=fp32",
            }
        ]

    root = bundle(tmp_path, valid)
    assert verify_bundle(root).ok is True

    def invalid(value: dict) -> None:
        valid(value)
        value["ui"]["slots"][0]["path"] = "experiments/export"

    root = bundle(tmp_path / "invalid", invalid)
    result = verify_bundle(root)

    assert result.ok is False
    assert any("/ 开头" in message for message in messages(result))


def test_a_symlinked_declared_file_is_rejected(tmp_path: Path) -> None:
    root = bundle(tmp_path)
    outside = tmp_path / "outside.py"
    outside.write_text("raise RuntimeError('outside')\n", encoding="utf-8")
    (root / "backend/entry.py").unlink()
    (root / "backend/entry.py").symlink_to(outside)

    result = verify_bundle(root)

    assert result.ok is False
    assert any("符号链接" in message for message in messages(result))


def test_the_packaged_onnx_bundle_verifies_with_checksums() -> None:
    packaged = Path(__file__).resolve().parents[2] / "src" / "batteryland" / "bundles"
    directory = packaged / "first_party" / "onnx_export" / "1.0.0"
    result = verify_bundle(directory)

    assert result.ok is True
    assert (directory / "checksums.json").is_file()

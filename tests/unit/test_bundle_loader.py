"""Bundle loader identity, containment and packaged-version isolation."""

from __future__ import annotations

import hashlib
import importlib
import json
import shutil
import tempfile
from pathlib import Path
from typing import Any, cast

import pytest

from batteryland.bundles.host import ExportHostSettings, HostPorts
from batteryland.bundles.loader import load_entry, load_module
from batteryland.config import Settings
from batteryland.storage.roots import StorageRoots

PACKAGED = Path(__file__).resolve().parents[2] / "src" / "batteryland" / "bundles" / "first_party"


def write_module(path: Path, value: str) -> None:
    path.write_text(f"VALUE = {value!r}\n", encoding="utf-8")


def test_same_path_and_bytes_share_one_module() -> None:
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "module.py"
        write_module(path, "first")
        first = load_module(path)
        second = load_module(path, "an-explicit-old-name")
        assert second is first


def test_changed_bytes_at_the_same_path_load_a_new_module() -> None:
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "module.py"
        write_module(path, "first")
        first = load_module(path)
        write_module(path, "second")
        second = load_module(path)

    assert second is not first
    assert first.VALUE == "first"
    assert second.VALUE == "second"


def test_identical_bytes_at_two_paths_are_distinct_modules() -> None:
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        first_path = root / "first.py"
        second_path = root / "second.py"
        write_module(first_path, "same")
        write_module(second_path, "same")
        first = load_module(first_path)
        second = load_module(second_path)

    assert first is not second
    assert Path(first.__file__).resolve() == first_path.resolve()
    assert Path(second.__file__).resolve() == second_path.resolve()


def test_one_explicit_name_for_two_paths_cannot_collide() -> None:
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory)
        first_path = root / "first.py"
        second_path = root / "second.py"
        write_module(first_path, "first")
        write_module(second_path, "second")
        first = load_module(first_path, "batteryland_fixed_name")
        second = load_module(second_path, "batteryland_fixed_name")

    assert first is not second
    assert first.VALUE == "first"
    assert second.VALUE == "second"
    assert first.__name__ != second.__name__


def test_load_module_rejects_a_file_outside_the_root() -> None:
    with tempfile.TemporaryDirectory() as directory:
        root = Path(directory) / "trusted"
        root.mkdir()
        outside = Path(directory) / "outside.py"
        write_module(outside, "outside")
        with pytest.raises(ValueError, match="可信目录"):
            load_module(outside, root=root)


def _bundle(tmp_path: Path, entry: str, *, extra: str | None = None) -> Path:
    root = tmp_path / "trusted"
    directory = root / "batteryland.test" / "1.0.0"
    directory.mkdir(parents=True)
    (directory / "entry.py").write_text(entry, encoding="utf-8")
    if extra is not None:
        (tmp_path / "outside.py").write_text(extra, encoding="utf-8")
    return root


def test_load_entry_calls_the_factory_inside_the_trusted_root(tmp_path: Path) -> None:
    root = _bundle(tmp_path, "def create(ports):\n    return ports\n")

    loaded = load_entry(
        root / "batteryland.test" / "1.0.0",
        "entry.py:create",
        cast(Any, object()),
        trusted_root=root,
    )

    assert loaded is not None


def test_load_entry_rejects_a_directory_outside_the_trusted_root(tmp_path: Path) -> None:
    root = _bundle(tmp_path, "def create(ports):\n    return ports\n")
    other = tmp_path / "other"
    other.mkdir()

    with pytest.raises(ValueError, match="可信目录"):
        load_entry(
            root / "batteryland.test" / "1.0.0",
            "entry.py:create",
            cast(Any, object()),
            trusted_root=other,
        )


def test_load_entry_rejects_parent_components_even_within_the_trusted_root(tmp_path: Path) -> None:
    root = _bundle(
        tmp_path,
        "def create(ports):\n    return ports\n",
        extra="def create(ports):\n    return ports\n",
    )

    with pytest.raises(ValueError, match="离开捆绑包目录"):
        load_entry(
            root / "batteryland.test" / "1.0.0",
            "../outside.py:create",
            cast(Any, object()),
            trusted_root=root,
        )


def test_load_entry_rejects_an_absolute_entry_path(tmp_path: Path) -> None:
    root = _bundle(tmp_path, "def create(ports):\n    return ports\n")
    directory = root / "batteryland.test" / "1.0.0"
    absolute = (directory / "entry.py").resolve()

    with pytest.raises(ValueError, match="离开捆绑包目录"):
        load_entry(
            directory,
            f"{absolute}:create",
            cast(Any, object()),
            trusted_root=root,
        )


def test_load_entry_rejects_a_symlinked_entry_that_escapes_the_bundle(tmp_path: Path) -> None:
    root = _bundle(
        tmp_path,
        "def create(ports):\n    return ports\n",
        extra="def create(ports):\n    return ports\n",
    )
    directory = root / "batteryland.test" / "1.0.0"
    (directory / "entry.py").unlink()
    (directory / "entry.py").symlink_to(tmp_path / "outside.py")

    with pytest.raises(ValueError, match="可信目录"):
        load_entry(
            directory,
            "entry.py:create",
            cast(Any, object()),
            trusted_root=root,
        )


def test_load_entry_rejects_missing_entry_and_missing_factory(tmp_path: Path) -> None:
    root = _bundle(tmp_path, "VALUE = 1\n")
    directory = root / "batteryland.test" / "1.0.0"

    with pytest.raises(ValueError, match="不存在"):
        load_entry(directory, "missing.py:create", cast(Any, object()), trusted_root=root)
    with pytest.raises(ValueError, match="入口不存在"):
        load_entry(directory, "entry.py:create", cast(Any, object()), trusted_root=root)


def write_checksums(directory: Path) -> None:
    payload = {
        path.relative_to(directory).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
        for path in sorted(directory.rglob("*"))
        if path.is_file() and path.name != "checksums.json" and "__pycache__" not in path.parts
    }
    (directory / "checksums.json").write_text(
        json.dumps(payload, indent=2) + "\n", encoding="utf-8"
    )


def copy_version(root: Path, version: str) -> Path:
    target = root / "onnx_export" / version
    shutil.copytree(
        PACKAGED / "onnx_export" / "1.0.0",
        target,
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
    )
    manifest_path = target / "manifest.json"
    payload = json.loads(manifest_path.read_text(encoding="utf-8"))
    payload["version"] = version
    manifest_path.write_text(
        json.dumps(payload, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    write_checksums(target)
    return target


def fake_ports(tmp_path: Path) -> HostPorts:
    settings = Settings(data_dir=tmp_path / "var", source_roots={})
    return HostPorts(
        settings=ExportHostSettings.from_settings(settings),
        roots=StorageRoots(settings.data_dir),
        reads=cast(Any, None),
        artifacts=cast(Any, None),
        checkpoints=None,
        provider=cast(Any, None),
        runtime=cast(Any, None),
    )


def test_copied_versions_load_distinct_service_classes(tmp_path: Path) -> None:
    root = tmp_path / "first_party"
    copy_version(root, "0.9.0")
    copy_version(root, "1.0.0")
    ports = fake_ports(tmp_path)

    older = load_entry(
        root / "onnx_export" / "0.9.0",
        "backend/entry.py:create_service",
        ports,
        trusted_root=root,
    )
    newer = load_entry(
        root / "onnx_export" / "1.0.0",
        "backend/entry.py:create_service",
        ports,
        trusted_root=root,
    )

    assert type(older) is not type(newer)
    assert type(older).__module__ != type(newer).__module__


def test_export_shim_reloads_without_executing_bundle_code(monkeypatch) -> None:
    import batteryland.bundles.loader as loader
    import batteryland.experiments.artifacts.export.service as shim

    def fail(*args, **kwargs):
        raise AssertionError("the import-safe shim must not load bundle code")

    monkeypatch.setattr(loader, "load_module", fail)
    reloaded = importlib.reload(shim)

    assert callable(reloaded.create_model_export_service)
    assert callable(reloaded.build_host_ports)
    assert not hasattr(reloaded, "ModelExportService")

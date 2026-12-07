"""Shared workspaces are created once atomically and verified on every use."""

import json
import os
from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.experiments.training.workspaces import workspace_fingerprint
from batteryland.providers.deeplatform.provider.workspace import (
    MANIFEST_NAME,
    ensure_workspace,
    verify_workspace,
)


@pytest.fixture(autouse=True)
def unfreeze_temporary_workspaces(tmp_path: Path):
    yield
    for path in sorted(tmp_path.rglob("*"), reverse=True):
        if path.is_dir() and not path.is_symlink():
            path.chmod(0o755)


def build_selected(tmp_path: Path, *, split_version: int = 1) -> dict:
    source_a = tmp_path / "source-a"
    source_b = tmp_path / "source-b"
    source_a.mkdir(exist_ok=True)
    source_b.mkdir(exist_ok=True)
    for name in ("a.pkl", "b.pkl"):
        (source_a / name).write_bytes(name.encode())
    (source_b / "c.pkl").write_bytes(b"c")
    label_dir = tmp_path / "labels"
    label_dir.mkdir(exist_ok=True)
    (label_dir / "CALCE_labels.json").write_text('{"a.pkl": 10}', encoding="utf-8")
    seen_dir = tmp_path / "seen"
    seen_dir.mkdir(exist_ok=True)
    (seen_dir / "seen.json").write_text('{"a.pkl": "seen"}', encoding="utf-8")
    provider_data = tmp_path / "runtime-datasets"
    (provider_data / "Life labels").mkdir(parents=True, exist_ok=True)
    (provider_data / "Life labels" / "CALCE_labels.json").write_text(
        '{"b.pkl": 20}', encoding="utf-8"
    )
    (provider_data / "seen_unseen_labels").mkdir(parents=True, exist_ok=True)
    (provider_data / "seen_unseen_labels" / "provider-seen.json").write_text(
        '{"b.pkl": "unseen"}', encoding="utf-8"
    )
    (provider_data / "seen_unseen_labels" / "all_seen_unseen_labels.json").write_text(
        '{"stale.pkl": "seen"}', encoding="utf-8"
    )
    metadata = {
        "a": {"labels": str(label_dir), "seen_unseen": str(seen_dir)},
        "b": {"labels": None, "seen_unseen": None},
    }
    roots = {"a": source_a, "b": source_b}
    split_identity = {
        "split_id": "split-1",
        "split_version": split_version,
        "provider_split_sha256": "a" * 64,
    }
    fingerprint = workspace_fingerprint(
        roots=roots,
        metadata=metadata,
        split_identity=split_identity,
        provider_revision="rev-1",
    )
    workspace_root = tmp_path / "workspaces"
    return {
        "source_roots": ["a", "b"],
        "metadata": metadata,
        "batteries": [
            {"file_name": "a.pkl", "source_path": str(source_a / "a.pkl")},
            {"file_name": "b.pkl", "source_path": str(source_a / "b.pkl")},
            {"file_name": "c.pkl", "source_path": str(source_b / "c.pkl")},
        ],
        "workspace_fingerprint": fingerprint,
        "workspace_root": str(workspace_root),
        "workspace": str(workspace_root / fingerprint),
    }


def test_workspace_is_created_once_and_frozen(tmp_path: Path):
    selected = build_selected(tmp_path)
    provider = tmp_path / "runtime-datasets"
    workspace = Path(selected["workspace"])

    assert (
        ensure_workspace(Path(selected["workspace_root"]), workspace, selected, provider)
        == workspace
    )
    first_inode = (workspace / "data" / "a.pkl").lstat().st_ino
    again = ensure_workspace(Path(selected["workspace_root"]), workspace, selected, provider)

    assert again == workspace
    assert (workspace / "data" / "a.pkl").lstat().st_ino == first_inode
    assert (workspace / "data" / "a.pkl").resolve() == (tmp_path / "source-a" / "a.pkl")
    assert (workspace / MANIFEST_NAME).is_file()
    assert (workspace / "Life labels" / "CALCE_labels.json").is_file()
    assert (workspace / "seen_unseen_labels" / "seen.json").is_file()
    merged = json.loads(
        (workspace / "seen_unseen_labels" / "all_seen_unseen_labels.json").read_text(
            encoding="utf-8"
        )
    )
    assert merged == {"a.pkl": "seen", "b.pkl": "unseen"}
    assert not any(path.name.startswith(".tmp-") for path in workspace.parent.iterdir())
    assert workspace.stat().st_mode & 0o222 == 0
    assert (workspace / "data" / "a.pkl").is_symlink()


def test_tampered_symlink_is_refused(tmp_path: Path):
    selected = build_selected(tmp_path)
    workspace = ensure_workspace(
        Path(selected["workspace_root"]),
        Path(selected["workspace"]),
        selected,
        tmp_path / "runtime-datasets",
    )
    link = workspace / "data" / "a.pkl"
    other = tmp_path / "other.pkl"
    other.write_bytes(b"other")
    link.parent.chmod(0o755)
    link.unlink()
    link.symlink_to(other)

    with pytest.raises(DomainError, match="differs|another file"):
        verify_workspace(workspace, selected, tmp_path / "runtime-datasets")
    with pytest.raises(DomainError, match="inconsistent"):
        ensure_workspace(
            Path(selected["workspace_root"]),
            Path(selected["workspace"]),
            selected,
            tmp_path / "runtime-datasets",
        )


def test_tampered_label_is_refused(tmp_path: Path):
    selected = build_selected(tmp_path)
    workspace = ensure_workspace(
        Path(selected["workspace_root"]),
        Path(selected["workspace"]),
        selected,
        tmp_path / "runtime-datasets",
    )
    label = workspace / "Life labels" / "CALCE_labels.json"
    label.chmod(0o644)
    label.write_text('{"a.pkl": 99}', encoding="utf-8")

    with pytest.raises(DomainError, match="differs from its source|inconsistent"):
        verify_workspace(workspace, selected, tmp_path / "runtime-datasets")


def test_changed_split_version_gets_another_workspace(tmp_path: Path):
    first = build_selected(tmp_path, split_version=1)
    second = build_selected(tmp_path, split_version=2)

    assert first["workspace"] != second["workspace"]
    assert Path(first["workspace"]).name != Path(second["workspace"]).name


def test_changed_label_source_gets_another_workspace(tmp_path: Path):
    first = build_selected(tmp_path)
    second = build_selected(tmp_path)
    (tmp_path / "labels" / "CALCE_labels.json").write_text('{"a.pkl": 11}', encoding="utf-8")
    fingerprint = workspace_fingerprint(
        roots={"a": tmp_path / "source-a", "b": tmp_path / "source-b"},
        metadata=second["metadata"],
        split_identity={
            "split_id": "split-1",
            "split_version": 1,
            "provider_split_sha256": "a" * 64,
        },
        provider_revision="rev-1",
    )
    assert fingerprint != first["workspace_fingerprint"]


def test_workspace_files_are_not_writable(tmp_path: Path):
    selected = build_selected(tmp_path)
    workspace = ensure_workspace(
        Path(selected["workspace_root"]),
        Path(selected["workspace"]),
        selected,
        tmp_path / "runtime-datasets",
    )

    for path in workspace.rglob("*"):
        if path.is_symlink():
            continue
        assert not path.stat().st_mode & 0o222, path
    assert not os.access(workspace, os.W_OK | os.X_OK)

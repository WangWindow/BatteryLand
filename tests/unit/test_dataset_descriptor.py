"""Optional dataset descriptors are validated, cached and never fatal."""

import json
import os
from pathlib import Path

from batteryland.datasets.descriptor import (
    DESCRIPTOR_FILENAME,
    DatasetDescriptors,
    load_descriptor,
)
from batteryland.providers.deeplatform.data_formats import DeeplatformDataFormats


def write_descriptor(root: Path, payload) -> Path:
    path = root / DESCRIPTOR_FILENAME
    path.write_text(
        payload if isinstance(payload, str) else json.dumps(payload),
        encoding="utf-8",
    )
    return path


def make_dirs(root: Path) -> None:
    for name in ("labels", "seen", "splits"):
        (root / name).mkdir(parents=True)


def test_missing_descriptor_keeps_the_defaults(tmp_path: Path) -> None:
    descriptor = load_descriptor("demo", tmp_path)

    assert descriptor.present is False
    assert descriptor.name is None
    assert descriptor.labels_dir is None
    assert descriptor.issues == ()


def test_valid_descriptor_resolves_fields_and_directories(tmp_path: Path) -> None:
    make_dirs(tmp_path)
    write_descriptor(
        tmp_path,
        {
            "schema": 1,
            "name": "Demo root",
            "description": "Processed cells",
            "owner": "Data admin",
            "version": "2024-06",
            "labels": "labels",
            "seen_unseen_labels": "seen",
            "splits": "splits",
            "datasets": {
                "CALCE": {"description": "Main", "category": ["benchmark", "lfp"]},
                "CALB": {},
            },
        },
    )

    descriptor = load_descriptor("demo", tmp_path)

    assert descriptor.present is True
    assert descriptor.schema == 1
    assert descriptor.name == "Demo root"
    assert descriptor.owner == "Data admin"
    assert descriptor.version == "2024-06"
    assert descriptor.labels_dir == tmp_path / "labels"
    assert descriptor.seen_unseen_dir == tmp_path / "seen"
    assert descriptor.splits_dir == tmp_path / "splits"
    assert descriptor.datasets["CALCE"].description == "Main"
    assert descriptor.datasets["CALCE"].category == ["benchmark", "lfp"]
    assert descriptor.datasets["CALB"].description is None
    assert descriptor.issues == ()
    record = descriptor.record()
    assert record["datasets"] == [
        {"name": "CALCE", "description": "Main", "category": ["benchmark", "lfp"]},
        {"name": "CALB", "description": None, "category": None},
    ]


def test_malformed_json_is_reported_not_raised(tmp_path: Path) -> None:
    write_descriptor(tmp_path, "{not json")

    descriptor = load_descriptor("demo", tmp_path)

    assert descriptor.present is True
    assert [issue.code for issue in descriptor.issues] == ["invalid_json"]
    assert descriptor.labels_dir is None


def test_unknown_keys_and_fields_are_reported(tmp_path: Path) -> None:
    make_dirs(tmp_path)
    write_descriptor(
        tmp_path,
        {
            "schema": 1,
            "name": "Demo",
            "surprise": True,
            "labels": "labels",
            "datasets": {"CALCE": {"owner": "someone"}},
        },
    )

    descriptor = load_descriptor("demo", tmp_path)

    codes = {(issue.code, issue.path) for issue in descriptor.issues}
    assert ("unknown_key", "surprise") in codes
    assert ("unknown_key", "datasets.CALCE.owner") in codes
    # Unknown keys do not discard the known fields.
    assert descriptor.name == "Demo"
    assert descriptor.labels_dir == tmp_path / "labels"


def test_absolute_and_escaping_paths_are_rejected(tmp_path: Path) -> None:
    outside = tmp_path.parent / "outside-labels"
    outside.mkdir()
    write_descriptor(
        tmp_path,
        {
            "schema": 1,
            "labels": str(outside),
            "seen_unseen_labels": "../outside-labels",
            "splits": "missing-splits",
        },
    )

    descriptor = load_descriptor("demo", tmp_path)

    codes = {issue.code for issue in descriptor.issues}
    assert "absolute_path" in codes
    assert "path_escape" in codes
    assert "missing_directory" in codes
    assert descriptor.labels_dir is None
    assert descriptor.seen_unseen_dir is None
    assert descriptor.splits_dir is None


def test_unsupported_schema_falls_back_entirely(tmp_path: Path) -> None:
    make_dirs(tmp_path)
    write_descriptor(tmp_path, {"schema": 2, "name": "Demo", "labels": "labels"})

    descriptor = load_descriptor("demo", tmp_path)

    assert descriptor.present is True
    assert descriptor.schema is None
    assert descriptor.name is None
    assert descriptor.labels_dir is None
    assert [issue.code for issue in descriptor.issues] == ["unsupported_schema"]


def test_invalid_split_manifest_is_reported_as_an_issue(tmp_path: Path) -> None:
    make_dirs(tmp_path)
    (tmp_path / "splits" / "bad.json").write_text('{"dataset": "demo"}', encoding="utf-8")
    write_descriptor(tmp_path, {"schema": 1, "splits": "splits"})

    descriptor = load_descriptor("demo", tmp_path, DeeplatformDataFormats(tmp_path))

    assert descriptor.splits_dir == tmp_path / "splits"
    assert [issue.code for issue in descriptor.issues] == ["invalid_split_manifest"]


def test_cached_descriptor_is_invalidated_by_the_file_stamp(tmp_path: Path) -> None:
    descriptors = DatasetDescriptors({"demo": tmp_path})
    write_descriptor(tmp_path, {"schema": 1, "name": "First"})

    assert descriptors.for_root("demo").name == "First"

    write_descriptor(tmp_path, {"schema": 1, "name": "Second"})
    # Some filesystems expose coarse timestamps; force a distinct stamp.
    path = tmp_path / DESCRIPTOR_FILENAME
    current = path.stat()
    os.utime(path, ns=(current.st_atime_ns, current.st_mtime_ns + 1_000_000_000))

    assert descriptors.for_root("demo").name == "Second"

    (tmp_path / DESCRIPTOR_FILENAME).unlink()
    assert descriptors.for_root("demo").present is False

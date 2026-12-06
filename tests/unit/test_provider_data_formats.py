"""DeepPlatform's split and label readers behind the provider capability."""

import json
import os
from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform.data_formats import (
    DeeplatformDataFormats,
    split_manifest,
)


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload), encoding="utf-8")


def test_read_split_returns_a_canonical_manifest(tmp_path: Path) -> None:
    formats = DeeplatformDataFormats(tmp_path)
    content = json.dumps(
        {
            "dataset": "CALCE",
            "train": ["a.pkl"],
            "val": ["b.pkl"],
            "test": ["c.pkl", "d.pkl"],
        }
    ).encode()

    manifest = formats.read_split(content)

    assert manifest.source_ref == ""
    assert manifest.dataset == "CALCE"
    assert manifest.train == ("a.pkl",)
    assert manifest.val == ("b.pkl",)
    assert manifest.test == ("c.pkl", "d.pkl")
    assert manifest.file_names() == {"a.pkl", "b.pkl", "c.pkl", "d.pkl"}
    assert manifest.document() == {
        "dataset": "CALCE",
        "train": ["a.pkl"],
        "val": ["b.pkl"],
        "test": ["c.pkl", "d.pkl"],
    }


@pytest.mark.parametrize(
    "payload",
    [
        {"dataset": "x", "train": [], "val": []},
        {"dataset": "", "train": [], "val": [], "test": []},
        {"dataset": "x", "train": [], "val": [], "test": [], "extra": []},
        {"dataset": "x", "train": "a.pkl", "val": [], "test": []},
        {"dataset": "x", "train": ["dir/a.pkl"], "val": [], "test": []},
        {"dataset": "x", "train": ["bad\\name.pkl"], "val": [], "test": []},
        {"dataset": "x", "train": [" padded.pkl"], "val": [], "test": []},
        {"dataset": "x", "train": [".."], "val": [], "test": []},
    ],
)
def test_read_split_rejects_invalid_documents(payload) -> None:
    formats = DeeplatformDataFormats(Path("/nonexistent"))
    with pytest.raises(DomainError):
        formats.read_split(json.dumps(payload).encode())


def test_read_split_rejects_malformed_json() -> None:
    formats = DeeplatformDataFormats(Path("/nonexistent"))
    with pytest.raises(DomainError):
        formats.read_split(b"{not json")


def test_split_manifest_helper_validates_a_decoded_payload() -> None:
    manifest = split_manifest(
        "relative/path.json",
        {"dataset": "demo", "train": ["a.pkl"], "val": ["b.pkl"], "test": ["c.pkl"]},
    )
    assert manifest.source_ref == "relative/path.json"
    assert manifest.dataset == "demo"


def test_split_manifests_reads_the_provider_folder_with_stable_references(tmp_path: Path) -> None:
    provider = tmp_path / "provider"
    folder = provider / "datasets/batteryLife/data_split"
    write_json(
        folder / "demo.json",
        {"dataset": "demo", "train": ["a.pkl"], "val": ["b.pkl"], "test": ["c.pkl"]},
    )

    manifests = DeeplatformDataFormats(provider).split_manifests()

    assert manifests is not None
    assert len(manifests) == 1
    assert manifests[0].source_ref == "datasets/batteryLife/data_split/demo.json"
    assert manifests[0].dataset == "demo"


def test_split_manifests_distinguishes_a_missing_folder(tmp_path: Path) -> None:
    assert DeeplatformDataFormats(tmp_path).split_manifests() is None


def test_provider_labels_apply_the_tongji_file_name_rule(tmp_path: Path) -> None:
    provider = tmp_path / "provider"
    write_json(
        provider / "datasets/batteryLife/Life labels/CALCE_labels.json",
        {"a.pkl": 11, "b.pkl": "not-a-number"},
    )
    write_json(
        provider / "datasets/batteryLife/Life labels/Tongji_labels.json",
        {"x-#1.pkl": 20},
    )
    reader = DeeplatformDataFormats(provider).provider_labels()

    assert reader.label("CALCE", "a.pkl") == 11
    assert reader.label("CALCE", "b.pkl") is None
    assert reader.label("Tongji", "x--1.pkl") == 20
    assert reader.label("Tongji", "missing--2.pkl") is None
    assert reader.label_file("Tongji", "x--1.pkl") == "Tongji_labels.json"


def test_dataset_labels_match_exactly_and_reload_on_change(tmp_path: Path) -> None:
    provider = tmp_path / "provider"
    write_json(
        provider / "datasets/batteryLife/Life labels/Tongji_labels.json",
        {"x-#1.pkl": 20},
    )
    owned = tmp_path / "owned"
    write_json(owned / "Tongji_labels.json", {"y--2.pkl": 44, "z-#3.pkl": 55})
    formats = DeeplatformDataFormats(provider)

    reader = formats.dataset_labels(owned)

    # A dataset-owned label is exact: the provider -#N remap does not apply.
    assert reader.label("Tongji", "y--2.pkl") == 44
    assert reader.label("Tongji", "z--3.pkl") is None
    assert reader.label("Tongji", "z-#3.pkl") == 55
    assert reader.label("Tongji", "y-#2.pkl") is None
    assert formats.provider_labels().label("Tongji", "x--1.pkl") == 20

    path = owned / "Tongji_labels.json"
    write_json(path, {"y--2.pkl": 99})
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))
    assert reader.label("Tongji", "y--2.pkl") == 99


def test_provider_labels_are_pinned_and_not_reloaded(tmp_path: Path) -> None:
    provider = tmp_path / "provider"
    path = provider / "datasets/batteryLife/Life labels/CALCE_labels.json"
    write_json(path, {"a.pkl": 11})
    reader = DeeplatformDataFormats(provider).provider_labels()

    assert reader.label("CALCE", "a.pkl") == 11
    write_json(path, {"a.pkl": 99})
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))

    assert reader.label("CALCE", "a.pkl") == 11

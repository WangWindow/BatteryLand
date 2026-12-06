"""Descriptor-owned splits and labels win; provider defaults remain the fallback."""

import json
import os
from pathlib import Path

from batteryland.common.storage import LocalSourceFiles
from batteryland.config import Settings
from batteryland.datasets.analysis.labels import DatasetLabelResolver
from batteryland.datasets.assets.service import ResourceService
from batteryland.datasets.catalog.indexer import FixedCatalogIndexer
from batteryland.datasets.descriptor import DESCRIPTOR_FILENAME, DatasetDescriptors
from batteryland.datasets.splits.service import SplitService
from batteryland.db.database import Database
from batteryland.db.documents.store import SQLiteDocumentStore
from batteryland.providers.deeplatform.provider.execution import ExecutionCoordinator


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload), encoding="utf-8")


def descriptor(root: Path, **fields) -> None:
    write_json(root / DESCRIPTOR_FILENAME, {"schema": 1, **fields})


def test_descriptor_splits_replace_provider_splits_for_that_root(tmp_path: Path) -> None:
    provider = tmp_path / "provider"
    write_json(
        provider / "datasets/batteryLife/data_split/provider.json",
        {
            "dataset": "provider-demo",
            "train": ["train.pkl"],
            "val": ["val.pkl"],
            "test": ["test.pkl"],
        },
    )
    root = tmp_path / "cells"
    for name in ("train.pkl", "val.pkl", "test.pkl"):
        (root / name).parent.mkdir(parents=True, exist_ok=True)
        (root / name).write_bytes(name.encode())
    write_json(
        root / "own-splits/own.json",
        {
            "dataset": "owner-demo",
            "train": ["train.pkl"],
            "val": ["val.pkl"],
            "test": ["test.pkl"],
        },
    )
    descriptor(root, splits="own-splits")

    settings = Settings(
        data_dir=tmp_path / "state", source_roots={"demo": root}, provider_root=provider
    )
    database = Database(settings.data_dir / "platform.sqlite")
    database.initialize()
    try:
        resources = ResourceService(database.unit_of_work, LocalSourceFiles(settings.source_roots))
        splits = SplitService(
            database.unit_of_work, SQLiteDocumentStore(database.unit_of_work), resources.files
        )
        FixedCatalogIndexer(settings, resources, database.unit_of_work, splits).index()

        items = splits.list(None, None, None, 1, 50)["items"]
        assert [item["name"] for item in items] == ["owner-demo"]
        details = splits.get(items[0]["id"])
        assert {source["root_alias"] for source in details["sources"]} == {"demo"}
    finally:
        database.engine.dispose()


def test_invalid_descriptor_split_is_skipped_without_failing_the_scan(tmp_path: Path) -> None:
    provider = tmp_path / "provider"
    root = tmp_path / "cells"
    (root / "train.pkl").parent.mkdir(parents=True, exist_ok=True)
    (root / "train.pkl").write_bytes(b"t")
    (root / "val.pkl").write_bytes(b"v")
    (root / "test.pkl").write_bytes(b"s")
    write_json(
        root / "own-splits/good.json",
        {"dataset": "good", "train": ["train.pkl"], "val": ["val.pkl"], "test": ["test.pkl"]},
    )
    write_json(root / "own-splits/bad.json", {"dataset": "bad", "train": ["train.pkl"]})
    descriptor(root, splits="own-splits")

    settings = Settings(
        data_dir=tmp_path / "state", source_roots={"demo": root}, provider_root=provider
    )
    database = Database(settings.data_dir / "platform.sqlite")
    database.initialize()
    try:
        resources = ResourceService(database.unit_of_work, LocalSourceFiles(settings.source_roots))
        splits = SplitService(
            database.unit_of_work, SQLiteDocumentStore(database.unit_of_work), resources.files
        )
        FixedCatalogIndexer(settings, resources, database.unit_of_work, splits).index()

        assert [item["name"] for item in splits.list(None, None, None, 1, 50)["items"]] == ["good"]
    finally:
        database.engine.dispose()


def make_label_dirs(base: Path, files: dict[str, dict]) -> Path:
    labels = base / "Life labels"
    labels.mkdir(parents=True)
    for name, payload in files.items():
        write_json(labels / name, payload)
    return labels


def test_dataset_labels_win_and_provider_fallback_keeps_the_tongji_rule(tmp_path: Path) -> None:
    provider = tmp_path / "provider"
    make_label_dirs(
        provider / "datasets/batteryLife",
        {
            "CALCE_labels.json": {"a.pkl": 11},
            "Tongji_labels.json": {"x-#1.pkl": 20},
        },
    )
    owned = tmp_path / "owned"
    owned_labels = make_label_dirs(owned, {"CALCE_labels.json": {"a.pkl": 33}})
    write_json(owned_labels / "Tongji_labels.json", {"y--2.pkl": 44, "z-#3.pkl": 55})
    descriptor(owned, labels="Life labels")
    other = tmp_path / "other"
    other.mkdir()

    resolver = DatasetLabelResolver(DatasetDescriptors({"owned": owned, "other": other}), provider)

    assert resolver.label("owned", "CALCE", "a.pkl") == 33
    assert resolver.label("owned", "Tongji", "y--2.pkl") == 44
    # A dataset-owned label is exact: the provider -#N remap does not apply.
    assert resolver.label("owned", "Tongji", "z--3.pkl") is None
    assert resolver.label("other", "CALCE", "a.pkl") == 11
    assert resolver.label("other", "Tongji", "x--1.pkl") == 20
    assert resolver.label_file("owned", "CALCE", "a.pkl") == "CALCE_labels.json"


def test_directory_created_after_first_scan_is_picked_up(tmp_path: Path) -> None:
    provider = tmp_path / "provider"
    make_label_dirs(
        provider / "datasets/batteryLife",
        {"CALCE_labels.json": {"a.pkl": 11}},
    )
    root = tmp_path / "cells"
    (root / "group").mkdir(parents=True)
    (root / "group" / "a.pkl").write_bytes(b"a")
    descriptor(root, labels="Life labels")

    settings = Settings(
        data_dir=tmp_path / "state", source_roots={"demo": root}, provider_root=provider
    )
    database = Database(settings.data_dir / "platform.sqlite")
    database.initialize()
    try:
        resources = ResourceService(database.unit_of_work, LocalSourceFiles(settings.source_roots))
        splits = SplitService(
            database.unit_of_work, SQLiteDocumentStore(database.unit_of_work), resources.files
        )
        descriptors = DatasetDescriptors({"demo": root})
        indexer = FixedCatalogIndexer(
            settings, resources, database.unit_of_work, splits, descriptors=descriptors
        )
        indexer.index()
        first = descriptors.for_root("demo")
        assert [issue.code for issue in first.issues] == ["missing_directory"]
        assert first.labels_dir is None
        resolver = DatasetLabelResolver(descriptors, provider)
        assert resolver.label("demo", "CALCE", "a.pkl") == 11

        # The administrator creates the directory after the descriptor and scan.
        owned = root / "Life labels"
        owned.mkdir()
        write_json(owned / "CALCE_labels.json", {"a.pkl": 33})

        indexer.index()
        second = descriptors.for_root("demo")
        assert second.labels_dir == owned
        assert second.issues == ()
        assert resolver.label("demo", "CALCE", "a.pkl") == 33
    finally:
        database.engine.dispose()


def test_dataset_owned_labels_reload_when_the_files_change(tmp_path: Path) -> None:
    provider = tmp_path / "provider"
    make_label_dirs(
        provider / "datasets/batteryLife",
        {"CALCE_labels.json": {"a.pkl": 11}},
    )
    root = tmp_path / "owned"
    labels = make_label_dirs(root, {"CALCE_labels.json": {"a.pkl": 22}})
    descriptor(root, labels="Life labels")
    resolver = DatasetLabelResolver(DatasetDescriptors({"owned": root}), provider)

    assert resolver.label("owned", "CALCE", "a.pkl") == 22

    path = labels / "CALCE_labels.json"
    write_json(path, {"a.pkl": 99})
    stat = path.stat()
    os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns + 1_000_000_000))

    # Same resolver instance: no restart and no new service.
    assert resolver.label("owned", "CALCE", "a.pkl") == 99


def make_coordinator(runtime: Path, roots: dict[str, Path]) -> ExecutionCoordinator:
    coordinator = object.__new__(ExecutionCoordinator)
    coordinator.runtime = runtime
    coordinator.descriptors = DatasetDescriptors(roots)
    return coordinator


def test_training_workspace_stages_descriptor_metadata_and_provider_fallback(
    tmp_path: Path,
) -> None:
    runtime = tmp_path / "runtime"
    make_label_dirs(
        runtime / "datasets/batteryLife",
        {"CALCE_labels.json": {"a.pkl": 1}, "Tongji_labels.json": {"b.pkl": 2}},
    )
    seen = runtime / "datasets/batteryLife" / "seen_unseen_labels"
    seen.mkdir(parents=True)
    write_json(seen / "seen.json", {"a.pkl": "seen"})

    owned = tmp_path / "owned"
    make_label_dirs(owned, {"CALCE_labels.json": {"a.pkl": 9}})
    owned_seen = owned / "Seen"
    owned_seen.mkdir()
    write_json(owned_seen / "owned-seen.json", {"a.pkl": "unseen"})
    descriptor(owned, labels="Life labels", seen_unseen_labels="Seen")
    other = tmp_path / "other"
    other.mkdir()

    coordinator = make_coordinator(runtime, {"owned": owned, "other": other})

    owned_workspace = tmp_path / "owned-workspace"
    coordinator._stage_workspace_metadata(owned_workspace, {"source_roots": ["owned"]})
    assert sorted(p.name for p in (owned_workspace / "Life labels").iterdir()) == [
        "CALCE_labels.json"
    ]
    assert sorted(p.name for p in (owned_workspace / "seen_unseen_labels").iterdir()) == [
        "owned-seen.json"
    ]

    other_workspace = tmp_path / "other-workspace"
    coordinator._stage_workspace_metadata(other_workspace, {"source_roots": ["other"]})
    assert sorted(p.name for p in (other_workspace / "Life labels").iterdir()) == [
        "CALCE_labels.json",
        "Tongji_labels.json",
    ]
    assert sorted(p.name for p in (other_workspace / "seen_unseen_labels").iterdir()) == [
        "seen.json"
    ]

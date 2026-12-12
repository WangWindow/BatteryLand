"""Built-in provider splits follow file content, not a dataset folder name."""

import json
from pathlib import Path

from batteryland.app.config import Settings
from batteryland.common.storage import LocalSourceFiles
from batteryland.datasets.assets.service import ResourceService
from batteryland.datasets.catalog.indexer import FixedCatalogIndexer
from batteryland.datasets.splits.service import SplitService
from batteryland.db.database import Database
from batteryland.db.documents.store import SQLiteDocumentStore
from tests.app_support import open_database
from tests.support import data_formats


def _provider(tmp_path: Path, members: dict[str, str]) -> Path:
    provider = tmp_path / "provider"
    folder = provider / "datasets" / "batteryLife" / "data_split"
    folder.mkdir(parents=True)
    (folder / "demo.json").write_text(
        json.dumps(
            {
                "dataset": "demo",
                "train": [members["train"]],
                "val": [members["val"]],
                "test": [members["test"]],
            }
        ),
        encoding="utf-8",
    )
    return provider


def _write_cells(root: Path, names: dict[str, bytes], folder: str = "") -> None:
    target = root / folder if folder else root
    target.mkdir(parents=True, exist_ok=True)
    for name, content in names.items():
        (target / name).write_bytes(content)


def _index(
    tmp_path: Path, roots: dict[str, Path], provider: Path
) -> tuple[Database, SplitService, FixedCatalogIndexer]:
    settings = Settings(
        data_dir=tmp_path / "state",
        source_roots=roots,
        provider_root=provider,
    )
    database = open_database(settings.data_dir / "platform.sqlite")
    resources = ResourceService(database.unit_of_work, LocalSourceFiles(settings.source_roots))
    splits = SplitService(
        database.unit_of_work,
        SQLiteDocumentStore(database.unit_of_work),
        resources.files,
    )
    indexer = FixedCatalogIndexer(
        settings, resources, database.unit_of_work, splits, data_formats(settings)
    )
    return database, splits, indexer


def test_renamed_root_gets_provider_splits_and_an_unrelated_root_does_not(tmp_path):
    provider = _provider(tmp_path, {"train": "train.pkl", "val": "val.pkl", "test": "test.pkl"})
    renamed = tmp_path / "relocated-cells"
    unrelated = tmp_path / "other-cells"
    _write_cells(
        renamed,
        {"train.pkl": b"t", "val.pkl": b"v", "test.pkl": b"s"},
        folder="a-nested-level",
    )
    _write_cells(unrelated, {"unrelated.pkl": b"u"})

    database, splits, indexer = _index(
        tmp_path, {"renamed": renamed, "unrelated": unrelated}, provider
    )
    try:
        indexer.index()
        builtins = splits.list(None, None, None, 1, 50)["items"]
        assert [item["name"] for item in builtins] == ["demo"]
        assert builtins[0]["origin"] == "builtin"
        details = splits.get(builtins[0]["id"])
        assert {source["root_alias"] for source in details["sources"]} == {"renamed"}
    finally:
        database.engine.dispose()


def test_partial_root_registers_the_split_and_reports_missing_members(tmp_path):
    provider = _provider(tmp_path, {"train": "train.pkl", "val": "val.pkl", "test": "test.pkl"})
    partial = tmp_path / "partial-cells"
    _write_cells(partial, {"train.pkl": b"t"})

    database, splits, indexer = _index(tmp_path, {"partial": partial}, provider)
    try:
        indexer.index()
        builtins = splits.list(None, None, None, 1, 50)["items"]
        assert [item["name"] for item in builtins] == ["demo"]
        assert builtins[0]["execution_ready"] is False
        assert builtins[0]["resolution"]["missing"] == 2
    finally:
        database.engine.dispose()


def test_root_with_no_provider_member_gets_no_builtin_split(tmp_path):
    provider = _provider(tmp_path, {"train": "train.pkl", "val": "val.pkl", "test": "test.pkl"})
    unrelated = tmp_path / "unrelated-cells"
    _write_cells(unrelated, {"some-other-cell.pkl": b"x"})

    database, splits, indexer = _index(tmp_path, {"unrelated": unrelated}, provider)
    try:
        indexer.index()
        assert splits.list(None, None, None, 1, 50)["items"] == []
    finally:
        database.engine.dispose()


def test_two_matching_roots_get_independent_splits(tmp_path):
    provider = _provider(tmp_path, {"train": "train.pkl", "val": "val.pkl", "test": "test.pkl"})
    first = tmp_path / "first root"
    second = tmp_path / "second root"
    _write_cells(first, {"train.pkl": b"one", "val.pkl": b"one", "test.pkl": b"one"})
    _write_cells(second, {"train.pkl": b"two", "val.pkl": b"two", "test.pkl": b"two"})

    database, splits, indexer = _index(tmp_path, {"first": first, "second": second}, provider)
    try:
        indexer.index()
        builtins = splits.list(None, None, None, 1, 50)["items"]
        assert len(builtins) == 2
        assert len({item["id"] for item in builtins}) == 2
        aliases = {
            source["root_alias"]
            for item in builtins
            for source in splits.get(item["id"])["sources"]
        }
        assert aliases == {"first", "second"}
    finally:
        database.engine.dispose()

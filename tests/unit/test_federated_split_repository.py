"""The federated split repository serializes identical content identities."""

from pathlib import Path

from tests.app_support import open_database

PAYLOAD = {
    "dataset": "demo",
    "clients": [
        {"name": "a", "files": ["a.pkl"]},
        {"name": "b", "files": ["b.pkl"]},
    ],
    "val": ["c.pkl"],
    "test": ["d.pkl"],
}


def test_second_creator_reuses_the_row_that_owns_the_content_hash(tmp_path: Path) -> None:
    database = open_database(tmp_path / "platform.sqlite")
    values = {
        "name": "auto:0123456789abcdef",
        "dataset": "demo",
        "base_split_id": "split-1",
        "base_split_version": 1,
        "content_hash": "a" * 64,
        "payload": PAYLOAD,
        "method": "random",
        "seed": 7,
        "client_count": 2,
        "ratio": None,
        "alpha": None,
    }
    try:
        with database.unit_of_work() as unit:
            first, inserted = unit.federated_splits.find_or_add("first", **values)
        assert inserted is True
        assert first["id"] == "first"

        with database.unit_of_work() as unit:
            second, inserted = unit.federated_splits.find_or_add("second", **values)

        assert inserted is False
        assert second["id"] == first["id"]
        assert second["payload"] == PAYLOAD
    finally:
        database.engine.dispose()

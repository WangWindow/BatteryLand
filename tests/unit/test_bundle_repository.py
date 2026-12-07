from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.db.database import Database
from batteryland.db.models import InstalledBundleRow
from tests.app_support import open_database


def add(
    database: Database,
    identity: str,
    version: str,
    *,
    active: bool = False,
    status: str = "installed",
) -> None:
    with database.unit_of_work() as unit:
        unit.session.add(
            InstalledBundleRow(
                id=identity,
                version=version,
                manifest_sha256="a" * 64,
                source="directory",
                source_ref=None,
                enabled=active,
                active=active,
                permissions={"ui_slots": []},
                settings={},
                host_api=">=1.0 <2.0",
                status=status,
            )
        )


@pytest.fixture
def database(tmp_path: Path):
    instance = open_database(tmp_path / "platform.sqlite")
    yield instance
    instance.engine.dispose()


def test_repository_reads_list_get_versions_and_active(database: Database) -> None:
    add(database, "batteryland.hello", "1.0.0", active=True)
    add(database, "batteryland.hello", "1.1.0", status="disabled")
    add(database, "batteryland.other", "2.0.0")

    with database.unit_of_work() as unit:
        rows = unit.bundles.list()
        assert [(row["id"], row["version"]) for row in rows] == [
            ("batteryland.hello", "1.0.0"),
            ("batteryland.hello", "1.1.0"),
            ("batteryland.other", "2.0.0"),
        ]
        assert unit.bundles.get("batteryland.hello", "1.1.0")["status"] == "disabled"
        assert unit.bundles.get("batteryland.missing", "1.0.0") is None
        assert [row["version"] for row in unit.bundles.versions("batteryland.hello")] == [
            "1.0.0",
            "1.1.0",
        ]
        assert unit.bundles.active("batteryland.hello")["version"] == "1.0.0"
        assert unit.bundles.active("batteryland.other") is None


def test_only_one_version_of_an_id_may_be_active(database: Database) -> None:
    add(database, "batteryland.hello", "1.0.0", active=True)

    with pytest.raises(DomainError) as failure:
        add(database, "batteryland.hello", "1.1.0", active=True)

    assert failure.value.symbol == "conflict"


def test_the_same_id_and_version_cannot_be_inserted_twice(database: Database) -> None:
    add(database, "batteryland.hello", "1.0.0")

    with pytest.raises(DomainError) as failure:
        add(database, "batteryland.hello", "1.0.0")

    assert failure.value.symbol == "conflict"

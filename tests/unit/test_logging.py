import logging
from pathlib import Path

import pytest

from batteryland.app.config import Settings
from batteryland.app.logging_setup import (
    FailureReporter,
    configure_logging,
    log_startup_facts,
    reset_logging,
)
from batteryland.providers.records import ProviderFacts
from tests.app_support import open_database


@pytest.fixture(autouse=True)
def clean_logging():
    yield
    reset_logging()


def test_configure_logging_creates_the_file_and_rotates(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "data", source_roots={})

    path = configure_logging(settings, max_bytes=250)

    assert path == settings.log_directory / "backend.log"
    assert path is not None and path.is_file()
    logger = logging.getLogger("batteryland.test.rotation")
    for index in range(40):
        logger.info("rotation line %d", index)
    for handler in logging.getLogger().handlers:
        handler.flush()

    assert path.stat().st_size > 0
    assert (path.parent / "backend.log.1").is_file()


def test_an_unwritable_log_file_does_not_stop_logging(tmp_path: Path, capsys) -> None:
    blocker = tmp_path / "blocker"
    blocker.write_text("not a directory")
    settings = Settings(data_dir=tmp_path / "data", source_roots={}, log_dir=blocker)

    path = configure_logging(settings)

    assert path is None
    assert "cannot create log file" in capsys.readouterr().err
    logging.getLogger("batteryland.test.unwritable").warning("still logging")
    assert "still logging" in capsys.readouterr().err


def test_periodic_failures_are_deduplicated_and_recovery_is_logged(caplog) -> None:
    now = 0.0
    reporter = FailureReporter(
        logging.getLogger("batteryland.test.periodic"),
        "Local scheduler tick",
        clock=lambda: now,
    )

    with caplog.at_level(logging.DEBUG, logger="batteryland.test.periodic"):
        try:
            raise RuntimeError("database is locked")
        except RuntimeError as exc:
            reporter.failed(exc)
        assert len(caplog.records) == 1
        assert caplog.records[0].exc_info is not None

        now = 599.0
        try:
            raise RuntimeError("database is locked")
        except RuntimeError as exc:
            reporter.failed(exc)
        assert len(caplog.records) == 1

        now = 600.0
        try:
            raise RuntimeError("database is locked")
        except RuntimeError as exc:
            reporter.failed(exc)
        assert len(caplog.records) == 2
        assert "has been failing for 600 seconds" in caplog.records[1].getMessage()

        now = 610.0
        reporter.recovered()
        reporter.recovered()
        assert len(caplog.records) == 3
        assert "recovered after 610 seconds" in caplog.records[2].getMessage()

        now = 620.0
        try:
            raise ValueError("different failure")
        except ValueError as exc:
            reporter.failed(exc)
        assert len(caplog.records) == 4
        assert caplog.records[3].exc_info is not None


def test_startup_facts_name_every_deployment_fact(tmp_path: Path, monkeypatch, caplog) -> None:
    settings = Settings(data_dir=tmp_path / "data", source_roots={})
    configure_logging(settings)
    monkeypatch.setattr(
        "batteryland.app.logging_setup.checkout_revision", lambda root=None: "rev-1"
    )
    monkeypatch.setattr(
        "batteryland.app.logging_setup.provider_facts",
        lambda *args, **kwargs: ProviderFacts("deeplatform", "provider-2"),
    )
    database = open_database(settings.data_dir / "platform.sqlite")
    try:
        with caplog.at_level(logging.INFO, logger="batteryland.app.logging_setup"):
            log_startup_facts(settings, database)
    finally:
        database.engine.dispose()

    text = caplog.text
    for label in (
        "python:",
        "platform:",
        "checkout:",
        "provider:",
        "migration head:",
        "data directory:",
        "log file:",
    ):
        assert label in text
    assert "checkout: rev-1" in text
    assert "provider: provider-2" in text
    assert "migration head: unknown" not in text
    assert str(settings.data_dir) in text
    assert str(settings.log_directory / "backend.log") in text

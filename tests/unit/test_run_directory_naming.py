"""New run directories are sortable and do not repeat the experiment id."""

import re
from datetime import datetime
from pathlib import Path

from batteryland.providers.deeplatform.bridge import (
    _rename_run_directory,
    run_directory_name,
)


def test_run_directory_name_is_sortable_and_random():
    first = run_directory_name(datetime(2026, 12, 7, 10, 11, 12, 123456))
    second = run_directory_name(datetime(2026, 12, 7, 10, 11, 12, 123457))

    assert first.startswith("20261207_101112_123456_")
    assert first < second
    assert first != run_directory_name(datetime(2026, 12, 7, 10, 11, 12, 123456))
    assert "experiment" not in first


def test_prepared_run_directory_is_renamed_without_the_experiment_id(tmp_path: Path):
    runs = tmp_path / "experiments" / "experiment-1" / "runs"
    original = runs / "experiment-1_20261207_101112_123456_999"
    original.mkdir(parents=True)
    (original / "config.yaml").write_text("mate: {}\n", encoding="utf-8")

    renamed = _rename_run_directory(original)

    assert renamed.parent == runs
    assert not original.exists()
    assert re.fullmatch(r"\d{8}_\d{6}_\d{6}_[0-9a-f]{8}", renamed.name)
    assert "experiment-1" not in renamed.name
    assert (renamed / "config.yaml").is_file()

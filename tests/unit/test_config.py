from pathlib import Path

import pytest

from batteryland.app.config import (
    DEFAULT_SOURCE_ALIAS,
    DEFAULT_SOURCE_ROOT,
    DEFAULT_UI_DIST,
    Settings,
)


def write_env(tmp_path: Path, monkeypatch, text: str) -> Path:
    path = tmp_path / "test.env"
    path.write_text(text)
    monkeypatch.setenv("BATTERYLAND_ENV_FILE", str(path))
    return path


def test_defaults_are_absolute_and_recorded_as_defaults(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("BATTERYLAND_ENV_FILE", str(tmp_path / "absent.env"))
    settings = Settings.from_env(tmp_path)

    assert settings.data_dir.is_absolute()
    assert settings.provider_root.is_absolute()
    assert settings.training_python.is_absolute()
    assert settings.source_roots == {DEFAULT_SOURCE_ALIAS: DEFAULT_SOURCE_ROOT.resolve()}
    assert settings.origins["data_dir"] == "argument (--data-dir)"
    assert settings.origins["source_roots"] == "default"
    assert settings.origins["analysis_workers"] == "default"
    assert settings.analysis_workers == 4
    assert settings.backend_port == 8000
    assert settings.ui_port == 5173
    assert settings.ui_dist == DEFAULT_UI_DIST
    assert settings.origins["ui_dist"] == "default"
    assert settings.log_level == "INFO"
    assert settings.log_directory == settings.data_dir / "logs"
    assert settings.log_backups == 5
    assert settings.origins["log_level"] == "default"
    assert settings.origins["log_dir"] == "default"
    assert settings.origins["log_backups"] == "default"
    assert settings.export_ttl_seconds == 604800
    assert settings.export_max_bytes == 2147483648
    assert settings.origins["export_ttl_seconds"] == "default"
    assert settings.origins["export_max_bytes"] == "default"


def test_env_file_values_are_used_and_reported(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "cells"
    root.mkdir()
    write_env(
        tmp_path,
        monkeypatch,
        "\n".join(
            [
                "# a comment",
                f"BATTERYLAND_DATA_DIR={tmp_path / 'file-data'}",
                f"BATTERYLAND_DATASET_ROOTS={root}",
                "BATTERYLAND_ANALYSIS_WORKERS=5",
            ]
        )
        + "\n",
    )

    settings = Settings.from_env()

    assert settings.data_dir == (tmp_path / "file-data").resolve()
    assert settings.source_roots == {"cells": root.resolve()}
    assert settings.analysis_workers == 5
    assert settings.origins["data_dir"] == ".env (BATTERYLAND_DATA_DIR)"
    assert settings.origins["source_roots"] == ".env (BATTERYLAND_DATASET_ROOTS)"
    assert settings.origins["analysis_workers"] == ".env (BATTERYLAND_ANALYSIS_WORKERS)"
    assert settings.origins["backend_port"] == "default"


def test_ui_dist_follows_an_env_file_relative_path(tmp_path: Path, monkeypatch) -> None:
    write_env(tmp_path, monkeypatch, "BATTERYLAND_UI_DIST=web-dist\n")

    settings = Settings.from_env()

    assert settings.ui_dist == (tmp_path / "web-dist").resolve()
    assert settings.origins["ui_dist"] == ".env (BATTERYLAND_UI_DIST)"


def test_log_settings_follow_env_files(tmp_path: Path, monkeypatch) -> None:
    write_env(
        tmp_path,
        monkeypatch,
        "\n".join(
            [
                f"BATTERYLAND_DATA_DIR={tmp_path / 'file-data'}",
                "BATTERYLAND_LOG_LEVEL=debug",
                "BATTERYLAND_LOG_DIR=custom-logs",
                "BATTERYLAND_LOG_BACKUPS=2",
            ]
        ),
    )

    settings = Settings.from_env()

    assert settings.log_level == "DEBUG"
    assert settings.log_directory == (tmp_path / "custom-logs").resolve()
    assert settings.log_backups == 2
    assert settings.origins["log_level"] == ".env (BATTERYLAND_LOG_LEVEL)"
    assert settings.origins["log_dir"] == ".env (BATTERYLAND_LOG_DIR)"
    assert settings.origins["log_backups"] == ".env (BATTERYLAND_LOG_BACKUPS)"


def test_real_environment_wins_over_env_file(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "cells"
    root.mkdir()
    write_env(
        tmp_path,
        monkeypatch,
        "\n".join(
            [
                f"BATTERYLAND_DATA_DIR={tmp_path / 'file-data'}",
                f"BATTERYLAND_DATASET_ROOTS={root}",
                "BATTERYLAND_ANALYSIS_WORKERS=5",
            ]
        ),
    )
    monkeypatch.setenv("BATTERYLAND_ANALYSIS_WORKERS", "7")
    monkeypatch.setenv("BATTERYLAND_BACKEND_PORT", "9000")

    settings = Settings.from_env()

    assert settings.analysis_workers == 7
    assert settings.origins["analysis_workers"] == ("environment (BATTERYLAND_ANALYSIS_WORKERS)")
    assert settings.backend_port == 9000
    assert settings.origins["backend_port"] == "environment (BATTERYLAND_BACKEND_PORT)"
    assert settings.data_dir == (tmp_path / "file-data").resolve()


def test_dataset_roots_derive_aliases_from_folder_names(tmp_path: Path, monkeypatch) -> None:
    first = tmp_path / "one" / "pool"
    second = tmp_path / "two" / "pool"
    other = tmp_path / "other"
    for path in (first, second, other):
        path.mkdir(parents=True)
    monkeypatch.setenv("BATTERYLAND_DATASET_ROOTS", f"{first},{second},{other}")

    settings = Settings.from_env(tmp_path)

    assert settings.source_roots == {
        "pool": first.resolve(),
        "pool_2": second.resolve(),
        "other": other.resolve(),
    }


def test_json_source_roots_win_over_dataset_roots(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "cells"
    root.mkdir()
    monkeypatch.setenv("BATTERYLAND_DATASET_ROOTS", str(tmp_path))
    monkeypatch.setenv("BATTERYLAND_SOURCE_ROOTS", '{"explicit": "' + str(root) + '"}')

    settings = Settings.from_env(tmp_path)

    assert settings.source_roots == {"explicit": root.resolve()}


@pytest.mark.parametrize(
    ("name", "value", "expected"),
    [
        ("BATTERYLAND_ANALYSIS_WORKERS", "abc", "BATTERYLAND_ANALYSIS_WORKERS"),
        ("BATTERYLAND_ANALYSIS_WORKERS", "0", "BATTERYLAND_ANALYSIS_WORKERS"),
        ("BATTERYLAND_ANALYSIS_WORKERS", "17", "BATTERYLAND_ANALYSIS_WORKERS"),
        (
            "BATTERYLAND_CATALOG_SCAN_INTERVAL_SECONDS",
            "1",
            "BATTERYLAND_CATALOG_SCAN_INTERVAL_SECONDS",
        ),
        ("BATTERYLAND_ANALYSIS_WAIT_SECONDS", "abc", "BATTERYLAND_ANALYSIS_WAIT_SECONDS"),
        ("BATTERYLAND_ANALYSIS_WAIT_SECONDS", "0", "BATTERYLAND_ANALYSIS_WAIT_SECONDS"),
        ("BATTERYLAND_ANALYSIS_TIMEOUT_SECONDS", "-1", "BATTERYLAND_ANALYSIS_TIMEOUT"),
        ("BATTERYLAND_ANALYSIS_MEMORY_LIMIT_BYTES", "0", "BATTERYLAND_ANALYSIS_MEMORY"),
        ("BATTERYLAND_COMPONENT_LIMIT", "0", "BATTERYLAND_COMPONENT_LIMIT"),
        ("BATTERYLAND_CHECKPOINT_LIMIT", "-5", "BATTERYLAND_CHECKPOINT_LIMIT"),
        ("BATTERYLAND_MAX_JOBS_PER_GPU", "0", "BATTERYLAND_MAX_JOBS_PER_GPU"),
        ("BATTERYLAND_MIN_FREE_GPU_BYTES", "-1", "BATTERYLAND_MIN_FREE_GPU_BYTES"),
        ("BATTERYLAND_AUTO_INDEX_CATALOG", "maybe", "BATTERYLAND_AUTO_INDEX_CATALOG"),
        ("BATTERYLAND_SOURCE_ROOTS", "not-json", "BATTERYLAND_SOURCE_ROOTS"),
        ("BATTERYLAND_SOURCE_ROOTS", "[]", "BATTERYLAND_SOURCE_ROOTS"),
        ("BATTERYLAND_SOURCE_ROOTS", '{"alias": 3}', "BATTERYLAND_SOURCE_ROOTS"),
        ("BATTERYLAND_DATASET_ROOTS", ",", "BATTERYLAND_DATASET_ROOTS"),
        ("BATTERYLAND_BACKEND_PORT", "0", "BATTERYLAND_BACKEND_PORT"),
        ("BATTERYLAND_UI_PORT", "70000", "BATTERYLAND_UI_PORT"),
        ("BATTERYLAND_LOG_LEVEL", "verbose", "BATTERYLAND_LOG_LEVEL"),
        ("BATTERYLAND_LOG_BACKUPS", "-1", "BATTERYLAND_LOG_BACKUPS"),
        ("BATTERYLAND_LOG_BACKUPS", "51", "BATTERYLAND_LOG_BACKUPS"),
    ],
)
def test_invalid_values_name_the_variable(
    tmp_path: Path, monkeypatch, name: str, value: str, expected: str
) -> None:
    monkeypatch.setenv("BATTERYLAND_ENV_FILE", str(tmp_path / "absent.env"))
    monkeypatch.setenv(name, value)
    with pytest.raises(ValueError, match=expected):
        Settings.from_env(tmp_path)


def test_problems_report_missing_roots_and_tools(tmp_path: Path) -> None:
    missing_root = tmp_path / "missing-root"
    missing_provider = tmp_path / "missing-provider"
    missing_python = tmp_path / "missing-python"
    settings = Settings(
        data_dir=tmp_path / "data",
        source_roots={"demo": missing_root},
        provider_root=missing_provider,
        training_python=missing_python,
    )

    problems = settings.problems()
    text = "\n".join(problems)

    assert str(missing_root) in text and "does not exist" in text
    assert str(missing_provider) in text
    assert str(missing_python) in text and "training features" in text
    assert settings.fatal_problems() == [f"dataset root 'demo' {missing_root} does not exist"]


def test_problems_report_no_dataset_root_and_unusable_data_directory(tmp_path: Path) -> None:
    data_file = tmp_path / "not-a-directory"
    data_file.write_text("x")
    settings = Settings(data_dir=data_file, source_roots={})

    problems = settings.problems()

    assert any("no dataset root configured" in item for item in problems)
    assert any("is not a directory" in item for item in problems)
    assert len(settings.fatal_problems()) == 2


def test_from_env_keeps_the_default_root_even_when_missing(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("BATTERYLAND_ENV_FILE", str(tmp_path / "absent.env"))
    monkeypatch.setenv("BATTERYLAND_SOURCE_ROOTS", "{}")

    settings = Settings.from_env(tmp_path)

    # An explicit empty map is honoured and reported rather than silently indexing nothing.
    assert settings.source_roots == {}
    assert any("no dataset root configured" in item for item in settings.problems())


def test_env_file_relative_paths_resolve_from_the_env_file(tmp_path: Path, monkeypatch) -> None:
    config_dir = tmp_path / "config"
    config_dir.mkdir()
    (config_dir / "cells").mkdir()
    env_file = config_dir / ".env"
    env_file.write_text(
        "BATTERYLAND_DATA_DIR=state\n"
        "BATTERYLAND_DATASET_ROOTS=cells\n"
        "BATTERYLAND_TRAINING_PYTHON=training/bin/python\n"
    )
    monkeypatch.setenv("BATTERYLAND_ENV_FILE", str(env_file))

    settings = Settings.from_env()

    assert settings.data_dir == (config_dir / "state").resolve()
    assert settings.source_roots == {"cells": (config_dir / "cells").resolve()}
    assert settings.training_python == (config_dir / "training/bin/python").resolve()


def test_the_documented_default_root_keeps_its_historical_alias(
    tmp_path: Path, monkeypatch
) -> None:
    # A catalogue registered before BATTERYLAND_DATASET_ROOTS existed is keyed by
    # this alias; listing the same folder by path must not orphan it.
    monkeypatch.setenv("BATTERYLAND_DATASET_ROOTS", str(DEFAULT_SOURCE_ROOT))

    settings = Settings.from_env(tmp_path)

    assert settings.source_roots == {DEFAULT_SOURCE_ALIAS: DEFAULT_SOURCE_ROOT}


def test_export_cache_limits_follow_env_files(tmp_path: Path, monkeypatch) -> None:
    write_env(
        tmp_path,
        monkeypatch,
        "BATTERYLAND_EXPORT_TTL_SECONDS=60\nBATTERYLAND_EXPORT_MAX_BYTES=1024\n",
    )

    settings = Settings.from_env(tmp_path / "data")

    assert settings.export_ttl_seconds == 60
    assert settings.export_max_bytes == 1024
    assert settings.origins["export_ttl_seconds"] == ".env (BATTERYLAND_EXPORT_TTL_SECONDS)"
    assert settings.origins["export_max_bytes"] == ".env (BATTERYLAND_EXPORT_MAX_BYTES)"

import logging
import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path

from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.config import Settings
from batteryland.db.database import Database

REPO_ROOT = Path(__file__).resolve().parents[2]


def clone_provider(tmp_path: Path) -> Path:
    """Copy the provider without git metadata; doctor verifies it by content."""
    destination = tmp_path / "provider"
    shutil.copytree(
        REPO_ROOT / "src/deeplatform",
        destination,
        ignore=shutil.ignore_patterns(".git", "__pycache__", "*.pyc"),
    )
    assert not (destination / ".git").exists()
    return destination


def free_ports(count: int) -> list[int]:
    ports = []
    for _ in range(count):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind(("127.0.0.1", 0))
            ports.append(listener.getsockname()[1])
    return ports


def run_doctor(tmp_path: Path, env_file: Path, environment: dict[str, str]):
    return subprocess.run(
        [sys.executable, "-m", "batteryland.main", "doctor"],
        cwd=REPO_ROOT,
        env=os.environ
        | {
            "BATTERYLAND_ENV_FILE": str(env_file),
            **environment,
        },
        capture_output=True,
        text=True,
        timeout=120,
    )


def test_doctor_prints_settings_sources_and_checks(tmp_path: Path) -> None:
    provider = clone_provider(tmp_path)
    dataset = tmp_path / "relocated-cells"
    dataset.mkdir()
    data_dir = tmp_path / "data"
    api_port, ui_port = free_ports(2)
    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                f"BATTERYLAND_DATA_DIR={data_dir}",
                f"BATTERYLAND_DATASET_ROOTS={dataset}",
                f"BATTERYLAND_PROVIDER_ROOT={provider}",
                f"BATTERYLAND_TRAINING_PYTHON={tmp_path / 'missing/python'}",
                f"BATTERYLAND_BACKEND_PORT={api_port}",
                f"BATTERYLAND_UI_PORT={ui_port}",
            ]
        )
        + "\n"
    )

    result = run_doctor(
        tmp_path,
        env_file,
        {"BATTERYLAND_ANALYSIS_WORKERS": "6"},
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert "Resolved settings" in result.stdout
    assert "[.env (BATTERYLAND_DATA_DIR)]" in result.stdout
    assert "[.env (BATTERYLAND_DATASET_ROOTS)]" in result.stdout
    assert "[environment (BATTERYLAND_ANALYSIS_WORKERS)]" in result.stdout
    assert "[default]" in result.stdout
    assert "dataset root 'relocated-cells'" in result.stdout
    assert "ok      provider identity" in result.stdout
    assert "warning training interpreter" in result.stdout
    assert "ok      database" in result.stdout
    assert "ok      API port" in result.stdout
    assert "ok      UI port" in result.stdout
    assert "0 failed" in result.stdout


def test_doctor_reports_the_log_directory(tmp_path: Path) -> None:
    provider = clone_provider(tmp_path)
    dataset = tmp_path / "cells"
    dataset.mkdir()
    log_dir = tmp_path / "logs"
    api_port, ui_port = free_ports(2)
    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                f"BATTERYLAND_DATA_DIR={tmp_path / 'data'}",
                f"BATTERYLAND_DATASET_ROOTS={dataset}",
                f"BATTERYLAND_PROVIDER_ROOT={provider}",
                f"BATTERYLAND_TRAINING_PYTHON={tmp_path / 'missing/python'}",
                f"BATTERYLAND_LOG_DIR={log_dir}",
                f"BATTERYLAND_BACKEND_PORT={api_port}",
                f"BATTERYLAND_UI_PORT={ui_port}",
            ]
        )
        + "\n"
    )

    result = run_doctor(tmp_path, env_file, {})

    assert result.returncode == 0, result.stdout + result.stderr
    assert f"log directory: {log_dir.resolve()}" in result.stdout
    assert f"ok      log directory: {log_dir.resolve()} (writable" in result.stdout
    assert "log level: INFO" in result.stdout
    assert "log backups: 5" in result.stdout


def test_doctor_reports_whether_the_ui_is_built(tmp_path: Path) -> None:
    provider = clone_provider(tmp_path)
    dataset = tmp_path / "cells"
    dataset.mkdir()
    ui_dist = tmp_path / "ui-dist"
    api_port, ui_port = free_ports(2)
    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                f"BATTERYLAND_DATA_DIR={tmp_path / 'data'}",
                f"BATTERYLAND_DATASET_ROOTS={dataset}",
                f"BATTERYLAND_PROVIDER_ROOT={provider}",
                f"BATTERYLAND_TRAINING_PYTHON={tmp_path / 'missing/python'}",
                f"BATTERYLAND_UI_DIST={ui_dist}",
                f"BATTERYLAND_BACKEND_PORT={api_port}",
                f"BATTERYLAND_UI_PORT={ui_port}",
            ]
        )
        + "\n"
    )

    missing = run_doctor(tmp_path, env_file, {})
    assert missing.returncode == 0, missing.stdout + missing.stderr
    assert f"UI build: {ui_dist} (not built)" in missing.stdout
    assert f"warning UI build: {ui_dist} is not built" in missing.stdout
    assert f"served at http://127.0.0.1:{api_port}/" in missing.stdout

    ui_dist.mkdir()
    (ui_dist / "index.html").write_text("<!doctype html>")
    built = run_doctor(tmp_path, env_file, {})
    assert built.returncode == 0, built.stdout + built.stderr
    assert f"UI build: {ui_dist} (built)" in built.stdout
    assert f"ok      UI build: {ui_dist} is built; served at http://127.0.0.1:{api_port}/" in (
        built.stdout
    )


def test_doctor_exits_non_zero_when_a_dataset_root_is_missing(tmp_path: Path) -> None:
    provider = clone_provider(tmp_path)
    api_port, ui_port = free_ports(2)
    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                f"BATTERYLAND_DATA_DIR={tmp_path / 'data'}",
                f"BATTERYLAND_DATASET_ROOTS={tmp_path / 'not-there'}",
                f"BATTERYLAND_PROVIDER_ROOT={provider}",
                f"BATTERYLAND_TRAINING_PYTHON={tmp_path / 'missing/python'}",
                f"BATTERYLAND_BACKEND_PORT={api_port}",
                f"BATTERYLAND_UI_PORT={ui_port}",
            ]
        )
    )

    result = run_doctor(tmp_path, env_file, {})

    assert result.returncode == 1
    assert "failed  dataset root" in result.stdout
    assert "does not exist" in result.stdout


def test_startup_logs_every_configuration_problem(tmp_path: Path, caplog) -> None:
    missing_root = tmp_path / "missing-root"
    settings = Settings(
        data_dir=tmp_path / "data",
        source_roots={"demo": missing_root},
        provider_root=tmp_path / "missing-provider",
        training_python=tmp_path / "missing-python",
    )

    with caplog.at_level(logging.WARNING, logger="batteryland.api.app"):
        with TestClient(create_app(settings, start_monitor=False)) as client:
            assert client.get("/health").status_code == 200

    messages = [record.getMessage() for record in caplog.records]
    assert any(
        "Configuration problem" in message and str(missing_root) in message for message in messages
    )
    assert any(str(settings.provider_root) in message for message in messages)
    assert any(str(settings.training_python) in message for message in messages)


def test_doctor_warns_about_registered_datasets_under_an_unconfigured_root(
    tmp_path: Path,
) -> None:
    provider = clone_provider(tmp_path)
    api_port, ui_port = free_ports(2)
    root = tmp_path / "renamed-pool"
    root.mkdir()
    env_file = tmp_path / ".env"
    env_file.write_text(
        "\n".join(
            [
                f"BATTERYLAND_DATA_DIR={tmp_path / 'data'}",
                f"BATTERYLAND_DATASET_ROOTS={root}",
                f"BATTERYLAND_PROVIDER_ROOT={provider}",
                f"BATTERYLAND_TRAINING_PYTHON={tmp_path / 'missing/python'}",
                f"BATTERYLAND_BACKEND_PORT={api_port}",
                f"BATTERYLAND_UI_PORT={ui_port}",
            ]
        )
    )
    # A catalogue registered under an alias that the configuration no longer has.
    database = Database(tmp_path / "data" / "platform.sqlite")
    database.initialize()
    with database.engine.begin() as connection:
        connection.exec_driver_sql(
            "INSERT INTO data_sources (id, name, root_alias, group_prefix, revision, "
            "availability, created_at) VALUES ('source-1', 'MATR', 'battery_life', 'MATR', "
            "1, 'available', '2026-12-06T00:00:00.000000+00:00')"
        )
    database.engine.dispose()

    result = run_doctor(tmp_path, env_file, {})

    assert "warning catalogue roots" in result.stdout
    assert "'battery_life' (1)" in result.stdout
    assert "BATTERYLAND_SOURCE_ROOTS" in result.stdout

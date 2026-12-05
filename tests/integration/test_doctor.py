import logging
import os
import socket
import subprocess
import sys
from pathlib import Path

from fastapi.testclient import TestClient

from batteryland.api.app import create_app
from batteryland.config import Settings
from batteryland.experiments.training.gateway import PROVIDER_COMMIT

REPO_ROOT = Path(__file__).resolve().parents[2]


def clone_provider(tmp_path: Path) -> Path:
    destination = tmp_path / "provider"
    subprocess.run(
        ["git", "clone", "--local", str(REPO_ROOT / "src/deeplatform"), str(destination)],
        check=True,
        capture_output=True,
        text=True,
    )
    subprocess.run(
        ["git", "-C", str(destination), "checkout", "--quiet", PROVIDER_COMMIT],
        check=True,
        capture_output=True,
        text=True,
    )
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

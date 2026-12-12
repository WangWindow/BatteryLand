"""Both module paths run the same command-line application."""

import subprocess
import sys

import pytest

from batteryland.app.main import main as application_main
from batteryland.main import main as compatibility_main


def test_the_compatibility_module_exposes_the_application_main() -> None:
    assert compatibility_main is application_main


@pytest.mark.parametrize("module", ["batteryland.main", "batteryland.app.main"])
def test_python_dash_m_runs_the_cli(module: str) -> None:
    result = subprocess.run(
        [sys.executable, "-m", module, "--help"],
        capture_output=True,
        text=True,
        timeout=60,
        env={"PATH": "", "BATTERYLAND_ENV_FILE": "/nonexistent.env"},
    )

    assert result.returncode == 0, result.stderr
    assert "Manage the BatteryLand backend" in result.stdout

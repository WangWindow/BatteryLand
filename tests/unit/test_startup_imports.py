"""Entry points and shared contracts must not pull in unrelated runtimes."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path


def test_provider_contract_imports_without_backend_dependencies() -> None:
    # The training interpreter does not install SQLAlchemy or FastAPI. Disable
    # site packages so the backend's dev environment cannot mask a new import.
    source = Path(__file__).resolve().parents[2] / "src"
    code = (
        "import sys\n"
        "sys.path.insert(0, sys.argv[1])\n"
        "from batteryland.providers.interface import TrainingProvider\n"
    )
    completed = subprocess.run(
        [sys.executable, "-I", "-S", "-c", code, str(source)],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert completed.returncode == 0, completed.stderr


def test_importing_main_does_not_import_the_container_or_analysis_stack() -> None:
    code = (
        "import sys\n"
        "import batteryland.app.main\n"
        "heavy = [\n"
        "    name\n"
        "    for name in (\n"
        "        'batteryland.app.container',\n"
        "        'batteryland.analysis.domain_shift.analysis',\n"
        "        'batteryland.analysis.domain_shift.model_features',\n"
        "        'batteryland.db.migrations.integrity',\n"
        "        'scipy',\n"
        "        'sklearn',\n"
        "        'pandas',\n"
        "        'joblib',\n"
        "    )\n"
        "    if name in sys.modules\n"
        "]\n"
        "assert not heavy, heavy\n"
    )
    completed = subprocess.run(
        [sys.executable, "-c", code],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert completed.returncode == 0, completed.stderr

"""CLI startup must not import the application it only needs for init/serve."""

from __future__ import annotations

import subprocess
import sys


def test_importing_main_does_not_import_the_container_or_analysis_stack() -> None:
    code = (
        "import sys\n"
        "import batteryland.main\n"
        "heavy = [\n"
        "    name\n"
        "    for name in (\n"
        "        'batteryland.container',\n"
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

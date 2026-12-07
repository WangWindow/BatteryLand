"""The scheduler package is a leaf; application edges meet it only at the seam."""

from __future__ import annotations

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "src" / "batteryland"
SCHEDULER = ROOT / "scheduler"

FORBIDDEN = (
    "batteryland.experiments",
    "batteryland.datasets",
    "batteryland.analysis",
    "batteryland.api",
    "batteryland.container",
)
ALLOWED_REVERSE_IMPORTS = frozenset(
    {
        "batteryland.scheduler.contract",
        "batteryland.scheduler.core",
        # Pure state names, sets and label texts; the one vocabulary shared
        # by the scheduler, experiment and analysis-run edges.
        "batteryland.scheduler.states",
    }
)


def _modules(root: Path) -> list[Path]:
    return sorted(
        path for path in root.rglob("*.py") if "__pycache__" not in path.parts and path.is_file()
    )


def _imports(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    found: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            found.append(node.module)
    return found


def _within(module: str, root: str) -> bool:
    return module == root or module.startswith(f"{root}.")


def _relative(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def test_scheduler_imports_no_application_service() -> None:
    offenders: list[str] = []
    for path in _modules(SCHEDULER):
        for module in _imports(path):
            if any(_within(module, root) for root in FORBIDDEN):
                offenders.append(f"{_relative(path)} imports {module}")
    assert not offenders, "The scheduler must stay inside common/config/db:\n" + "\n".join(
        offenders
    )


def test_application_imports_the_scheduler_only_through_contract_and_core() -> None:
    offenders: list[str] = []
    for path in _modules(ROOT):
        if path.relative_to(ROOT).parts[0] == "scheduler":
            continue
        for module in _imports(path):
            if _within(module, "batteryland.scheduler") and module not in ALLOWED_REVERSE_IMPORTS:
                offenders.append(f"{_relative(path)} imports {module}")
    assert not offenders, (
        "Reverse scheduler imports must use scheduler.contract or scheduler.core:\n"
        + "\n".join(offenders)
    )

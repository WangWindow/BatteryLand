"""Inspect dependency edges without executing provider or worker modules."""

import ast
from functools import cache
from importlib.util import resolve_name
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[2] / "src"
BACKEND = SOURCE / "batteryland"


def modules(root: Path) -> list[Path]:
    return sorted(path for path in root.rglob("*.py") if "__pycache__" not in path.parts)


@cache
def imports(path: Path) -> frozenset[str]:
    """Return qualified names, including package imports and relative imports."""
    package = ".".join(path.parent.relative_to(SOURCE).parts)
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    names: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            module = resolve_name("." * node.level + (node.module or ""), package)
            names.update(f"{module}.{alias.name}" for alias in node.names)
    return frozenset(names)


def within(name: str, root: str) -> bool:
    return name == root or name.startswith(f"{root}.")

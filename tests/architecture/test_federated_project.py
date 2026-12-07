"""The federated client project stays independent of the platform backend.

The new distribution must not import ``batteryland``.  The platform's legacy
runner is the only consumer during the transition; only the two transitional
plugin modules may import the client project, and that allowlist may shrink.
"""

from __future__ import annotations

import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CLIENT = ROOT / "src" / "batteryland_federated"
BACKEND = ROOT / "src" / "batteryland"

# The legacy in-process runner composes the two strategy interfaces, the real
# client task uses the client library over HTTP and the provider capability
# builds its strategy list from the new registry.  The legacy entries disappear
# when the separate server project replaces the in-process runner.
ALLOWED_CLIENT_IMPORTERS = {
    "providers/deeplatform/federated/base.py",
    "providers/deeplatform/federated/client.py",
    "providers/deeplatform/federated/support.py",
    "providers/deeplatform/federated/task.py",
}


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


def test_client_project_does_not_import_the_platform() -> None:
    offenders = [
        f"{path.relative_to(CLIENT)} imports {module}"
        for path in _modules(CLIENT)
        for module in _imports(path)
        if _within(module, "batteryland")
    ]
    assert not offenders, "Federated client must stay platform-independent:\n" + "\n".join(
        offenders
    )


def test_platform_imports_the_client_only_from_the_transitional_modules() -> None:
    observed: set[str] = set()
    offenders: list[str] = []
    for path in _modules(BACKEND):
        relative = path.relative_to(BACKEND).as_posix()
        for module in _imports(path):
            if not _within(module, "batteryland_federated"):
                continue
            if relative in ALLOWED_CLIENT_IMPORTERS:
                observed.add(relative)
            else:
                offenders.append(f"{relative} imports {module}")
    assert not offenders, "Unexpected imports of the federated client:\n" + "\n".join(offenders)
    stale = ALLOWED_CLIENT_IMPORTERS - observed
    assert not stale, "Remove resolved importers from ALLOWED_CLIENT_IMPORTERS: " + ", ".join(
        sorted(stale)
    )


def test_client_project_uses_namespace_packages() -> None:
    offenders = [str(path) for path in CLIENT.rglob("__init__.py")]
    assert not offenders, "batteryland_federated uses namespace packages; remove: " + ", ".join(
        offenders
    )

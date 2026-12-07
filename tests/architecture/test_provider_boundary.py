"""Architecture boundary between the core, the contract and provider plugins.

The backend core may import :mod:`batteryland.provider` but never a concrete
plugin under :mod:`batteryland.providers`.  A plugin may use the framework-
agnostic infrastructure listed below but must not grow a dependency on an
application service.  The remaining next-lane coupling is explicit and can only
shrink: a resolved exception must be deleted from the allowlist.
"""

from __future__ import annotations

import ast
from collections.abc import Iterable
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "src" / "batteryland"
PROVIDERS = ROOT / "providers"
CONTRACT = ROOT / "provider"

# The composition root selects the plugin through the registry.  The registry
# itself owns the only lazy import of ``batteryland.providers.<name>``; no other
# core module may name the plugin package.
ALLOWED_PROVIDER_CALLERS = {
    "container.py": "composition root",
    "provider/registry.py": "plugin registry lazy import",
}

FORBIDDEN_PLUGIN_ROOTS = (
    "batteryland.experiments",
    "batteryland.scheduler",
    "batteryland.datasets",
    "batteryland.analysis",
    "batteryland.api",
)

# Framework-agnostic helpers the adapter legitimately shares with the core.
# They contain no application state and no use-case logic.
PLUGIN_SHARED_MODULES = {
    "batteryland.experiments.training.runtime": "training interpreter probe",
    "batteryland.experiments.training.paths": "managed experiment path helpers",
    "batteryland.experiments.training.materializer": "atomic execution-file publisher",
}

# DeepPlatform coupling that deliberately remains outside the plugin.  Resolved
# entries must be deleted; the next-lane worklist is now empty.
NEXT_LANE_TRAINING_COUPLING: dict[tuple[str, str], str] = {}

# Knowledge the import scanner cannot see.  Resolved entries must be deleted.
NEXT_LANE_KNOWLEDGE: tuple[tuple[str, str], ...] = ()

# Provider data-layout strings may appear in the plugin, docs and tests only.
PROVIDER_DATA_STRINGS = ("datasets/batteryLife", "data_split", "Life labels")

# A provider plugin owns runtimes, not the host's storage.  Any exception is a
# deliberate migration step and must shrink away; nothing is allowed today.
PROVIDER_STORAGE_IMPORTS: dict[str, str] = {}

# Provider-run artifacts carry a neutral origin.  The contract module owns both
# the stored value and the compatibility helper; every other core module must
# import one of those symbols instead of spelling an origin.  Resolved users
# must be deleted from this allowlist, or the stale check below fails.
PROCESS_ORIGIN_MODULE = "provider/records.py"
PROCESS_ORIGIN_VALUE = "provider_process"
LEGACY_PROCESS_ORIGIN_VALUE = "deeplatform_process"
PROCESS_ORIGIN_USERS: dict[str, frozenset[str]] = {
    "experiments/results/service.py": frozenset({"PROCESS_ORIGIN"}),
    "experiments/artifacts/service.py": frozenset({"PROCESS_ORIGIN"}),
    "experiments/artifacts/repository.py": frozenset({"is_process_origin"}),
    "experiments/checkpoints/service.py": frozenset({"is_process_origin"}),
    "experiments/artifacts/export/service.py": frozenset({"is_process_origin"}),
}

# Modules whose import outside experiments/ and providers/ is forbidden.  An
# entry whose module file no longer exists is stale and must be removed, so
# this watchlist can only shrink.
COUPLED_TRAINING_MODULES = frozenset(
    {
        "batteryland.experiments.training.materializer",
        "batteryland.experiments.training.paths",
        "batteryland.experiments.training.resources",
        "batteryland.experiments.training.runtime",
    }
)


def _modules() -> list[Path]:
    return sorted(
        path for path in ROOT.rglob("*.py") if "__pycache__" not in path.parts and path.is_file()
    )


def _relative(path: Path) -> str:
    return path.relative_to(ROOT).as_posix()


def _imports(path: Path) -> list[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    found: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            found.extend(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            found.append(node.module)
    return found


def _names_imported_from(path: Path, module: str) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    return {
        alias.name
        for node in ast.walk(tree)
        if isinstance(node, ast.ImportFrom) and node.level == 0 and node.module == module
        for alias in node.names
    }


def _within(module: str, root: str) -> bool:
    return module == root or module.startswith(f"{root}.")


def _format_failure(
    title: str,
    offenders: Iterable[str],
    allowlist: Iterable[str] = (),
) -> str:
    lines = [title]
    lines.extend(f"  {item}" for item in offenders)
    lines.extend(f"  allowlisted: {item}" for item in allowlist)
    for path, reason in NEXT_LANE_KNOWLEDGE:
        lines.append(f"  next lane: {path} ({reason})")
    return "\n".join(lines)


def test_core_imports_the_contract_not_a_plugin() -> None:
    offenders: list[str] = []
    for path in _modules():
        relative = _relative(path)
        if relative.startswith("providers/"):
            continue
        for module in _imports(path):
            if _within(module, "batteryland.providers"):
                if relative not in ALLOWED_PROVIDER_CALLERS:
                    offenders.append(f"{relative} imports {module}")
    assert not offenders, _format_failure(
        "Core modules importing a provider plugin:",
        offenders,
        (f"{path} ({reason})" for path, reason in ALLOWED_PROVIDER_CALLERS.items()),
    )


def test_plugins_do_not_import_application_services() -> None:
    offenders: list[str] = []
    observed: set[tuple[str, str]] = set()
    for path in _modules():
        relative = _relative(path)
        if not relative.startswith("providers/"):
            continue
        for module in _imports(path):
            if module in PLUGIN_SHARED_MODULES:
                observed.add((relative, module))
                continue
            if any(_within(module, root) for root in FORBIDDEN_PLUGIN_ROOTS):
                offenders.append(f"{relative} imports {module}")
    assert not offenders, _format_failure(
        "Provider plugin importing application services:",
        offenders,
        (f"{module} ({reason})" for module, reason in PLUGIN_SHARED_MODULES.items()),
    )
    stale = set(PLUGIN_SHARED_MODULES) - {module for _, module in observed}
    assert not stale, (
        "Remove resolved shared-module exceptions from PLUGIN_SHARED_MODULES: "
        + ", ".join(sorted(stale))
    )


def test_training_coupling_outside_experiments_is_allowlisted() -> None:
    offenders: list[str] = []
    observed: set[tuple[str, str]] = set()
    for path in _modules():
        relative = _relative(path)
        if relative.startswith(("experiments/", "providers/")):
            continue
        for module in _imports(path):
            if module not in COUPLED_TRAINING_MODULES:
                continue
            key = (relative, module)
            if key in NEXT_LANE_TRAINING_COUPLING:
                observed.add(key)
            else:
                offenders.append(f"{relative} imports {module}")
    assert not offenders, _format_failure(
        "Training coupling outside experiments/ and providers/:",
        offenders,
        (
            f"{path} imports {module} ({reason})"
            for (path, module), reason in NEXT_LANE_TRAINING_COUPLING.items()
        ),
    )
    stale = set(NEXT_LANE_TRAINING_COUPLING) - observed
    assert not stale, (
        "Remove resolved next-lane exceptions from NEXT_LANE_TRAINING_COUPLING: "
        + ", ".join(sorted(f"{path} -> {module}" for path, module in stale))
    )
    missing = {
        module
        for module in COUPLED_TRAINING_MODULES
        if not (ROOT / f"{module.removeprefix('batteryland.').replace('.', '/')}.py").is_file()
    }
    assert not missing, "Remove stale modules from COUPLED_TRAINING_MODULES: " + ", ".join(
        sorted(missing)
    )


def test_contract_package_is_framework_agnostic() -> None:
    forbidden = (*FORBIDDEN_PLUGIN_ROOTS, "batteryland.providers")
    offenders = [
        f"{_relative(path)} imports {module}"
        for path in sorted(CONTRACT.rglob("*.py"))
        if "__pycache__" not in path.parts
        for module in _imports(path)
        if any(_within(module, root) for root in forbidden)
    ]
    assert not offenders, _format_failure("Contract importing framework code:", offenders)


def test_provider_plugins_do_not_open_host_storage() -> None:
    offenders: list[str] = []
    observed: set[str] = set()
    for path in sorted(PROVIDERS.rglob("*.py")):
        if "__pycache__" in path.parts or not path.is_file():
            continue
        relative = _relative(path)
        if "sqlite3" in _imports(path) or "platform.sqlite" in path.read_text(encoding="utf-8"):
            if relative in PROVIDER_STORAGE_IMPORTS:
                observed.add(relative)
            else:
                offenders.append(relative)
    assert not offenders, _format_failure(
        "Provider plugins reading the host database:",
        offenders,
        (f"{path} ({reason})" for path, reason in PROVIDER_STORAGE_IMPORTS.items()),
    )
    stale = set(PROVIDER_STORAGE_IMPORTS) - observed
    assert not stale, (
        "Remove resolved provider storage exceptions from PROVIDER_STORAGE_IMPORTS: "
        + ", ".join(sorted(stale))
    )


def test_provider_data_layout_stays_in_the_plugin() -> None:
    offenders: list[str] = []
    for path in _modules():
        relative = _relative(path)
        if relative.startswith("providers/"):
            continue
        text = path.read_text(encoding="utf-8")
        for value in PROVIDER_DATA_STRINGS:
            if value in text:
                offenders.append(f"{relative} contains {value!r}")
    assert not offenders, _format_failure(
        "Provider data layout outside batteryland/providers:", offenders
    )


def test_provider_process_origin_is_neutral_and_compatible() -> None:
    contract = ROOT / PROCESS_ORIGIN_MODULE
    contract_text = contract.read_text(encoding="utf-8")
    assert contract_text.count(LEGACY_PROCESS_ORIGIN_VALUE) == 1, (
        "Keep the legacy process origin only in the compatibility helper: " + PROCESS_ORIGIN_MODULE
    )
    assert contract_text.count(PROCESS_ORIGIN_VALUE) == 1, (
        "Define the neutral process origin once in " + PROCESS_ORIGIN_MODULE
    )

    offenders: list[str] = []
    observed: set[str] = set()
    contract_symbols = {"PROCESS_ORIGIN", "LEGACY_PROCESS_ORIGIN", "is_process_origin"}
    for path in _modules():
        relative = _relative(path)
        if relative == PROCESS_ORIGIN_MODULE:
            continue
        text = path.read_text(encoding="utf-8")
        if LEGACY_PROCESS_ORIGIN_VALUE in text:
            offenders.append(f"{relative} contains the legacy process origin")
        if PROCESS_ORIGIN_VALUE in text:
            offenders.append(f"{relative} contains the process origin literal")
        imported = _names_imported_from(path, "batteryland.provider.records")
        expected = PROCESS_ORIGIN_USERS.get(relative)
        if expected is None:
            leaked = imported & contract_symbols
            if leaked:
                offenders.append(
                    f"{relative} uses {', '.join(sorted(leaked))} without an allowlist entry"
                )
            continue
        observed.add(relative)
        unexpected = (imported & contract_symbols) - expected
        if unexpected:
            offenders.append(
                f"{relative} imports unused {', '.join(sorted(unexpected))} "
                "from batteryland.provider.records"
            )
        missing = expected - imported
        if missing:
            offenders.append(
                f"{relative} does not import {', '.join(sorted(missing))} "
                "from batteryland.provider.records"
            )
        unused = {name for name in expected if name not in text}
        if unused:
            offenders.append(f"{relative} does not use {', '.join(sorted(unused))}")
    assert not offenders, _format_failure(
        "Process origin leaking outside batteryland.provider.records:", offenders
    )
    stale = set(PROCESS_ORIGIN_USERS) - observed
    assert not stale, (
        "Remove resolved process origin users from PROCESS_ORIGIN_USERS: "
        + ", ".join(sorted(stale))
    )


def test_batteryland_has_no_init_files() -> None:
    offenders = [
        str(path) for path in sorted(ROOT.rglob("__init__.py")) if "__pycache__" not in path.parts
    ]
    assert not offenders, "BatteryLand uses namespace packages; remove: " + ", ".join(offenders)

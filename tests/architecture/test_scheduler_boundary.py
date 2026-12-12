"""The scheduler package is a leaf; application edges meet it only at the seam."""

from __future__ import annotations

from tests.architecture.imports import BACKEND, imports, modules, within

SCHEDULER = BACKEND / "scheduler"

FORBIDDEN = (
    "batteryland.experiments",
    "batteryland.datasets",
    "batteryland.analysis",
    "batteryland.audit",
    "batteryland.api",
    "batteryland.app.container",
    "batteryland.app.composition",
    "fastapi",
    "starlette",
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


def test_scheduler_imports_no_application_service() -> None:
    offenders: list[str] = []
    for path in modules(SCHEDULER):
        for module in imports(path):
            if any(within(module, root) for root in FORBIDDEN):
                offenders.append(f"{path.relative_to(BACKEND)} imports {module}")
    assert not offenders, "The scheduler must stay inside common/app.config/db:\n" + "\n".join(
        offenders
    )


def test_application_uses_only_public_scheduler_modules() -> None:
    offenders: list[str] = []
    for path in modules(BACKEND):
        if path.is_relative_to(SCHEDULER):
            continue
        for module in imports(path):
            if within(module, "batteryland.scheduler") and not any(
                within(module, root) for root in ALLOWED_REVERSE_IMPORTS
            ):
                offenders.append(f"{path.relative_to(BACKEND)} imports {module}")
    assert not offenders, (
        "Reverse scheduler imports must use scheduler.contract, core or states:\n"
        + "\n".join(offenders)
    )

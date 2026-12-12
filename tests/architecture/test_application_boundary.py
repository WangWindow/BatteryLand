"""New features belong to their domain; HTTP and wiring stay at the edges."""

from collections import Counter
from importlib import import_module

from fastapi import APIRouter
from fastapi.routing import APIRoute

from batteryland.api.routers import API_PREFIX, ROUTERS
from tests.architecture.imports import BACKEND, SOURCE, imports, modules, within


def test_business_logic_does_not_depend_on_http_or_wiring() -> None:
    forbidden = (
        "batteryland.api",
        "batteryland.app.composition",
        "batteryland.app.container",
        "fastapi",
    )
    offenders = []
    for domain in ("datasets", "experiments", "analysis", "audit"):
        for path in modules(BACKEND / domain):
            if path.name.endswith("routes.py") or path.name == "schemas.py":
                continue
            for name in imports(path):
                if any(within(name, root) for root in forbidden):
                    offenders.append(f"{path.relative_to(BACKEND)} imports {name}")
    assert not offenders, "\n".join(offenders)


def test_domain_routers_are_registered_once() -> None:
    # Discover only in this test. Production registration order is explicit:
    # static paths must take precedence over parameterized routes.
    for path in BACKEND.rglob("*routes.py"):
        module = import_module(".".join(path.relative_to(SOURCE).with_suffix("").parts))
        for name, router in vars(module).items():
            if isinstance(router, APIRouter):
                assert sum(item is router for item in ROUTERS) == 1, (
                    f"Register {module.__name__}.{name} once in api/routers.py"
                )


def test_http_operations_are_unique() -> None:
    operations = Counter(
        (method, route.path_format)
        for router in ROUTERS
        for route in router.routes
        if isinstance(route, APIRoute)
        for method in route.methods
    )
    assert not [path for _, path in operations if path.startswith(f"{API_PREFIX}/")]
    assert not [operation for operation, count in operations.items() if count > 1]

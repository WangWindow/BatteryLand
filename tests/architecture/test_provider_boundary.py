"""Keep the training contract, concrete providers and application independent."""

from pathlib import Path

from tests.architecture.imports import BACKEND, imports, modules, within

PROVIDERS = BACKEND / "providers"
CONTRACT_MODULES = frozenset(
    {"data_formats", "features", "federated", "interface", "records", "registry"}
)
CONTRACT = tuple(PROVIDERS / f"{name}.py" for name in sorted(CONTRACT_MODULES))


def plugin_modules() -> list[Path]:
    """Implementation files live below plugin subdirectories, not at providers root."""
    return [path for path in modules(PROVIDERS) if path.parent != PROVIDERS]


def concrete_plugin_import(name: str) -> bool:
    """True for batteryland.providers.<x> unless <x> is one of the contract modules."""
    prefix = "batteryland.providers."
    if not name.startswith(prefix):
        return False
    return name.removeprefix(prefix).split(".", 1)[0] not in CONTRACT_MODULES


FORBIDDEN_PLUGIN_ROOTS = (
    "batteryland.experiments",
    "batteryland.scheduler",
    "batteryland.datasets",
    "batteryland.analysis",
    "batteryland.audit",
    "batteryland.api",
    "batteryland.app.composition",
    "batteryland.app.container",
    "batteryland.db",
    "batteryland.federated_server",
    "fastapi",
    "starlette",
    "sqlalchemy",
    "sqlite3",
)

PROVIDER_DATA_STRINGS = ("datasets/batteryLife", "data_split", "Life labels")

# Only these readers and writers know about the provider origin of artifacts.
# Never write the old name; existing runs must still be readable.
PROCESS_ORIGIN_USERS = {
    "experiments/results/service.py": {"PROCESS_ORIGIN"},
    "experiments/artifacts/service.py": {"PROCESS_ORIGIN"},
    "experiments/artifacts/repository.py": {"is_process_origin"},
    "experiments/checkpoints/service.py": {"is_process_origin"},
    "experiments/artifacts/export/service.py": {"is_process_origin"},
}


def test_core_imports_the_contract_not_a_plugin() -> None:
    # Even the composition root selects a provider via the lazy registry.
    offenders = [
        f"{path.relative_to(BACKEND)} imports {name}"
        for path in modules(BACKEND)
        if not path.is_relative_to(PROVIDERS)
        for name in imports(path)
        if concrete_plugin_import(name)
    ]
    assert not offenders, "\n".join(offenders)


def test_plugins_do_not_import_application_services() -> None:
    offenders = [
        f"{path.relative_to(BACKEND)} imports {name}"
        for path in plugin_modules()
        for name in imports(path)
        if any(within(name, root) for root in FORBIDDEN_PLUGIN_ROOTS)
    ]
    assert not offenders, "\n".join(offenders)


def test_contract_package_is_framework_agnostic() -> None:
    offenders = [
        f"{path.relative_to(BACKEND)} imports {name}"
        for path in CONTRACT
        for name in imports(path)
        if any(within(name, root) for root in FORBIDDEN_PLUGIN_ROOTS)
        or concrete_plugin_import(name)
    ]
    assert not offenders, "\n".join(offenders)


def test_training_implementation_stays_inside_experiments() -> None:
    public = ("batteryland.experiments.training.runs", "batteryland.experiments.training.routes")
    # Only the composition root pairs the scheduler adapters with their store.
    wiring = "app/composition.py"
    wiring_only = (
        "batteryland.experiments.training.training_executor",
        "batteryland.experiments.training.training_store",
    )
    offenders: list[str] = []
    for path in modules(BACKEND):
        relative = path.relative_to(BACKEND).as_posix()
        if path.is_relative_to(BACKEND / "experiments"):
            continue
        for name in imports(path):
            if not within(name, "batteryland.experiments.training"):
                continue
            if any(within(name, root) for root in public):
                continue
            if relative == wiring and any(within(name, root) for root in wiring_only):
                continue
            offenders.append(f"{relative} imports {name}")
    assert not offenders, "\n".join(offenders)


def test_provider_plugins_do_not_open_host_storage() -> None:
    offenders = [
        path.relative_to(BACKEND)
        for path in plugin_modules()
        if "platform.sqlite" in path.read_text(encoding="utf-8")
    ]
    assert not offenders


def test_provider_data_layout_stays_in_the_plugin() -> None:
    for path in modules(BACKEND):
        if path.is_relative_to(PROVIDERS) and path not in CONTRACT:
            continue
        text = path.read_text(encoding="utf-8")
        for value in PROVIDER_DATA_STRINGS:
            assert value not in text, f"{path.relative_to(BACKEND)} contains {value!r}"


def test_provider_process_origin_is_neutral_and_compatible() -> None:
    contract = PROVIDERS / "records.py"
    literals = ("provider_process", "deeplatform_process")
    symbols = {"PROCESS_ORIGIN", "LEGACY_PROCESS_ORIGIN", "is_process_origin"}
    observed = {}
    for path in modules(BACKEND):
        text = path.read_text(encoding="utf-8")
        for value in literals:
            assert text.count(value) == (1 if path == contract else 0), (
                f"Define {value!r} exactly once in providers/records.py; check {path}"
            )
        used = {
            name.removeprefix("batteryland.providers.records.")
            for name in imports(path)
            if name.startswith("batteryland.providers.records.")
        } & symbols
        if used:
            observed[path.relative_to(BACKEND).as_posix()] = used
    assert observed == PROCESS_ORIGIN_USERS


def test_batteryland_has_no_init_files() -> None:
    offenders = list(BACKEND.rglob("__init__.py"))
    assert not offenders, "BatteryLand uses namespace packages; remove: " + ", ".join(
        map(str, offenders)
    )

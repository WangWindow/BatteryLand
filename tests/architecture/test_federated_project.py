"""The federated client project stays independent of the platform backend.

The client distribution must not import ``batteryland``. Only the federated
provider adapters may import the client project; platform core stays
independent of its protocol and model codec.
"""

from __future__ import annotations

from tests.architecture.imports import BACKEND, SOURCE, imports, modules, within

CLIENT = SOURCE / "batteryland_federated"

# The in-process runner composes the strategy interfaces, while the real client
# task and room model adapter use the client protocol and safetensors codec. Keep
# those imports at the provider boundary, not in platform core.
ALLOWED_CLIENT_IMPORTERS = {
    "providers/deeplatform/federated/base.py",
    "providers/deeplatform/federated/client.py",
    "providers/deeplatform/federated/room/room_model.py",
    "providers/deeplatform/federated/support.py",
    "providers/deeplatform/federated/task.py",
}


def test_client_project_does_not_import_the_platform() -> None:
    offenders = [
        f"{path.relative_to(CLIENT)} imports {module}"
        for path in modules(CLIENT)
        for module in imports(path)
        if within(module, "batteryland")
    ]
    assert not offenders, "Federated client must stay platform-independent:\n" + "\n".join(
        offenders
    )


def test_only_federated_provider_adapters_import_the_client() -> None:
    observed: set[str] = set()
    offenders: list[str] = []
    for path in modules(BACKEND):
        relative = path.relative_to(BACKEND).as_posix()
        for module in imports(path):
            if not within(module, "batteryland_federated"):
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

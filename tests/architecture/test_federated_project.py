"""The federated library stays independent of the platform backend.

The federated distribution contains both the client library and the server
application; it must not import ``batteryland``.  Only the federated provider
adapters may import the library, and platform core stays independent of its
protocol and model codec.
"""

from __future__ import annotations

from tests.architecture.imports import BACKEND, SOURCE, imports, modules, within

FEDERATED = SOURCE / "batteryland_federated"

# The federated library composes both strategy halves for its room server, while
# the real client task and room model adapter use the client protocol and
# safetensors codec. Keep those imports at the provider boundary, not in
# platform core.
ALLOWED_FEDERATED_IMPORTERS = {
    "federated_server/manager.py",
    "providers/deeplatform/federated/base.py",
    "providers/deeplatform/federated/client.py",
    "providers/deeplatform/federated/room/room_model.py",
    "providers/deeplatform/federated/support.py",
}


def test_federated_library_does_not_import_the_platform() -> None:
    offenders = [
        f"{path.relative_to(FEDERATED)} imports {module}"
        for path in modules(FEDERATED)
        for module in imports(path)
        if within(module, "batteryland")
    ]
    assert not offenders, "Federated library must stay platform-independent:\n" + "\n".join(
        offenders
    )


def test_only_federated_provider_adapters_import_the_library() -> None:
    observed: set[str] = set()
    offenders: list[str] = []
    for path in modules(BACKEND):
        relative = path.relative_to(BACKEND).as_posix()
        for module in imports(path):
            if not within(module, "batteryland_federated"):
                continue
            if relative in ALLOWED_FEDERATED_IMPORTERS:
                observed.add(relative)
            else:
                offenders.append(f"{relative} imports {module}")
    assert not offenders, "Unexpected imports of the federated library:\n" + "\n".join(offenders)
    stale = ALLOWED_FEDERATED_IMPORTERS - observed
    assert not stale, "Remove resolved importers from ALLOWED_FEDERATED_IMPORTERS: " + ", ".join(
        sorted(stale)
    )


def test_federated_library_uses_namespace_packages() -> None:
    offenders = [str(path) for path in FEDERATED.rglob("__init__.py")]
    assert not offenders, "batteryland_federated uses namespace packages; remove: " + ", ".join(
        offenders
    )

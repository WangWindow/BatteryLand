"""Select and lazily import the configured training-provider plugin.

A provider is selected by ``BATTERYLAND_PROVIDER``.  A bare lowercase name (the
default is ``deeplatform``) loads ``batteryland.providers.<name>.gateway``; the
qualified form ``module:factory`` loads ``factory`` from any importable module,
which lets tests and third-party plugins live outside ``batteryland.providers``.
This module is the only place outside ``batteryland/providers/`` that names a
plugin module, and the import stays lazy so the API package can be imported (for
example to generate OpenAPI) without importing a training framework.
"""

from __future__ import annotations

import importlib
import re
from pathlib import Path

from batteryland.config import Settings
from batteryland.provider.interface import TrainingProvider

_PLUGIN_NAME = re.compile(r"^[a-z][a-z0-9_]*$")
_MODULE_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$")
_FACTORY_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class ProviderSelectionError(ValueError):
    """``BATTERYLAND_PROVIDER`` does not name an installed plugin."""


def _invalid(name: str, detail: str) -> ProviderSelectionError:
    return ProviderSelectionError(
        f"Invalid training provider {name!r}: {detail}. BATTERYLAND_PROVIDER must "
        "name an installed plugin (for example 'deeplatform') or a callable in "
        "the form 'module:factory'"
    )


def _import(module_name: str, name: str) -> object:
    try:
        return importlib.import_module(module_name)
    except ModuleNotFoundError as exc:
        missing = exc.name or ""
        if missing == module_name or module_name.startswith(f"{missing}."):
            raise ProviderSelectionError(
                f"Unknown training provider {name!r}; BATTERYLAND_PROVIDER module "
                f"{module_name!r} is not installed"
            ) from exc
        raise


def load_provider(
    settings: Settings,
    *,
    experiment_root: Path | None = None,
    storage_root: Path | None = None,
) -> TrainingProvider:
    """Instantiate the plugin named by ``settings.provider``.

    Args:
        settings: Deployment settings, including the selected provider name.
        experiment_root: Managed experiments directory when it differs from
            ``settings.data_dir / "experiments"``.
        storage_root: Managed storage root when it differs from ``settings.data_dir``.

    Returns:
        The configured provider implementation.

    Raises:
        ProviderSelectionError: The name is malformed or has no installable plugin.
    """
    name = settings.provider
    if ":" in name:
        module_name, _, factory_name = name.partition(":")
        if (
            _MODULE_NAME.fullmatch(module_name) is None
            or _FACTORY_NAME.fullmatch(factory_name) is None
        ):
            raise _invalid(name, "the qualified form requires 'module:factory'")
        module = _import(module_name, name)
        factory = getattr(module, factory_name, None)
        if not callable(factory):
            raise ProviderSelectionError(
                f"Training provider {name!r} has no callable {factory_name!r} in "
                f"{module_name!r}; BATTERYLAND_PROVIDER must name a module:factory "
                "entry point"
            )
        return factory(
            settings,
            experiment_root=experiment_root,
            storage_root=storage_root,
        )
    if not _PLUGIN_NAME.fullmatch(name):
        raise _invalid(name, "a bare plugin name must be lowercase")
    module_name = f"batteryland.providers.{name}.gateway"
    module = _import(module_name, name)
    create_provider = getattr(module, "create_provider", None)
    if not callable(create_provider):
        raise ProviderSelectionError(
            f"Training provider {name!r} has no create_provider(settings) entry point; "
            "BATTERYLAND_PROVIDER must name an installed plugin"
        )
    return create_provider(
        settings,
        experiment_root=experiment_root,
        storage_root=storage_root,
    )

"""Select and lazily import the configured training-provider plugin.

This module is the only place outside ``batteryland/providers/`` that names a
plugin module.  The import stays lazy so the API package can be imported (for
example to generate OpenAPI) without importing a training framework.
"""

from __future__ import annotations

import importlib
import re
from pathlib import Path

from batteryland.config import Settings
from batteryland.provider.interface import TrainingProvider

_PLUGIN_NAME = re.compile(r"^[a-z][a-z0-9_]*$")


class ProviderSelectionError(ValueError):
    """``BATTERYLAND_PROVIDER`` does not name an installed plugin."""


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
    if not _PLUGIN_NAME.fullmatch(name):
        raise ProviderSelectionError(
            f"Unknown training provider {name!r}; BATTERYLAND_PROVIDER must be a "
            "lowercase plugin name such as 'deeplatform'"
        )
    module_name = f"batteryland.providers.{name}.gateway"
    try:
        module = importlib.import_module(module_name)
    except ModuleNotFoundError as exc:
        missing = exc.name or ""
        if missing == module_name or module_name.startswith(f"{missing}."):
            raise ProviderSelectionError(
                f"Unknown training provider {name!r}; set BATTERYLAND_PROVIDER to an "
                "installed plugin package under batteryland.providers"
            ) from exc
        raise
    create_provider = getattr(module, "create_provider", None)
    if not callable(create_provider):
        raise ProviderSelectionError(
            f"Training provider {name!r} has no create_provider(settings) entry point"
        )
    return create_provider(
        settings,
        experiment_root=experiment_root,
        storage_root=storage_root,
    )

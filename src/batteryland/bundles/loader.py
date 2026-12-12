"""Load a verified first-party bundle entry point inside the backend process.

The packaged bundle layout (``<id>/<version>/backend/entry.py``) is data, not an
importable package: version directories are not Python identifiers.  This module
loads those files by path and caches one module object per resolved file so the
legacy compatibility shim and the runtime factory share the same classes.

Only call this for a directory that passed :func:`verify_bundle`; it never
decides whether a bundle is trusted.
"""

from __future__ import annotations

import hashlib
import importlib.util
import sys
from pathlib import Path
from types import ModuleType

from batteryland.bundles.host import HostPorts


def load_module(path: Path, name: str | None = None) -> ModuleType:
    """Execute one Python file as a module and cache it under ``name``."""
    resolved = Path(path).resolve(strict=True)
    module_name = name or f"_batteryland_bundle_{_digest(resolved)}"
    existing = sys.modules.get(module_name)
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(module_name, resolved)
    if spec is None or spec.loader is None:
        raise ImportError(f"无法加载捆绑包模块：{resolved}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        sys.modules.pop(module_name, None)
        raise
    return module


def _digest(path: Path) -> str:
    return hashlib.sha256(str(path).encode()).hexdigest()[:16]


def load_entry(bundle_directory: Path, entry: str, ports: HostPorts) -> object:
    """Call the manifest's ``module:factory`` entry with the injected ports."""
    module_path, _, factory_name = entry.partition(":")
    if not module_path or not factory_name:
        raise ValueError(f"无效的捆绑包入口：{entry}")
    root = Path(bundle_directory).resolve(strict=True)
    target = (root / module_path).resolve(strict=True)
    if not target.is_file() or not target.is_relative_to(root):
        raise ValueError(f"捆绑包入口不在捆绑包目录内：{module_path}")
    module = load_module(target)
    factory = getattr(module, factory_name, None)
    if not callable(factory):
        raise ValueError(f"捆绑包入口不存在：{entry}")
    return factory(ports)

"""Load a verified first-party bundle entry point inside the backend process.

The packaged bundle layout (``<id>/<version>/backend/entry.py``) is data, not an
importable package: version directories are not Python identifiers.  This module
loads those files by path and caches one module object per ``(resolved path,
file content)`` pair.  Cache identity never depends on a caller-supplied name,
so an older entry file passing a fixed module name cannot collide with another
version or another copy of the same file.

Only call this for a directory that passed :func:`verify_bundle`; callers pass
the trusted root so a symlink or ``..`` cannot escape the reviewed tree.
"""

from __future__ import annotations

import hashlib
import importlib.util
import sys
import threading
from pathlib import Path
from types import ModuleType

from batteryland.bundles.host import HostPorts

_CACHE: dict[tuple[Path, str], ModuleType] = {}
_LOCK = threading.RLock()


def _module_name(path: Path, content_digest: str) -> str:
    material = f"{path}\0{content_digest}".encode()
    return f"_batteryland_bundle_{hashlib.sha256(material).hexdigest()[:32]}"


def _contained(path: Path, root: Path, label: str) -> Path:
    try:
        resolved = path.resolve(strict=True)
        trusted = Path(root).resolve(strict=True)
    except OSError as exc:
        raise ValueError(f"{label}不存在：{path}") from exc
    if not resolved.is_relative_to(trusted):
        raise ValueError(f"{label}不在可信目录内：{path}")
    return resolved


def load_module(path: Path, name: str | None = None, *, root: Path | None = None) -> ModuleType:
    """Execute one Python file as a module and cache it by path and content.

    ``name`` is accepted for callers from earlier stages and ignored: a module
    name derived from the cache key is the only identity this loader uses.
    """
    resolved = Path(path).resolve(strict=True)
    if root is not None:
        _contained(resolved, root, "捆绑包模块")
    content_digest = hashlib.sha256(resolved.read_bytes()).hexdigest()
    key = (resolved, content_digest)
    module_name = _module_name(resolved, content_digest)
    with _LOCK:
        cached = _CACHE.get(key)
        if cached is not None:
            return cached
        existing = sys.modules.get(module_name)
        if existing is not None:
            _CACHE[key] = existing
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
        _CACHE[key] = module
        return module


def load_entry(
    bundle_directory: Path,
    entry: str,
    ports: HostPorts,
    *,
    trusted_root: Path,
) -> object:
    """Call the manifest's ``module:factory`` entry with the injected ports.

    The entry target must resolve to a regular file inside both the bundle
    directory and the trusted root.  Absolute paths, ``..`` components, symlink
    escapes and missing factories are rejected before any code runs.
    """
    module_path, _, factory_name = entry.partition(":")
    if not module_path or not factory_name:
        raise ValueError(f"无效的捆绑包入口：{entry}")
    relative = Path(module_path)
    if relative.is_absolute() or ".." in relative.parts:
        raise ValueError(f"捆绑包入口不能离开捆绑包目录：{module_path}")
    root = _contained(Path(bundle_directory), bundle_directory, "捆绑包目录")
    trusted = _contained(Path(trusted_root), trusted_root, "可信捆绑包目录")
    try:
        target = (root / relative).resolve(strict=True)
    except OSError as exc:
        raise ValueError(f"捆绑包入口不存在：{module_path}") from exc
    if not target.is_file():
        raise ValueError(f"捆绑包入口不是文件：{module_path}")
    if not target.is_relative_to(root) or not target.is_relative_to(trusted):
        raise ValueError(f"捆绑包入口不在可信目录内：{module_path}")
    module = load_module(target, root=root)
    factory = getattr(module, factory_name, None)
    if not callable(factory):
        raise ValueError(f"捆绑包入口不存在：{entry}")
    return factory(ports)

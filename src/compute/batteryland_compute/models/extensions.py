"""Load trusted DeepPlatform revisions for a single job."""

import hashlib
import importlib.util
import inspect
import sys
from contextlib import redirect_stdout
from functools import cache
from pathlib import Path

import torch
from torch import nn


@cache
def _resolve(scope: str, name: str, digest: str):
    if scope not in ("model", "loss", "optimizers", "schedulers", "hook"):
        raise ValueError("Unsupported uploaded component category")
    root = Path("components").resolve(strict=True)
    path = root / f"{scope}.py"
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError("Component snapshot changed")
    if str(root) not in sys.path:
        sys.path.insert(0, str(root))

    from core.register.registryhub import R

    identity = f"batteryland_extension_{digest}"
    spec = importlib.util.spec_from_file_location(identity, path)
    if spec is None or spec.loader is None:
        raise ImportError(identity)
    module = importlib.util.module_from_spec(spec)
    sys.modules[identity] = module
    with redirect_stdout(sys.stderr):
        spec.loader.exec_module(module)
    return R[scope].get(name)


def create(config: dict, scope: str, **bindings):
    item = config.get("extensions", {}).get(scope)
    if item is None:
        return None
    build = _resolve(scope, item["type"], item["digest"])
    with redirect_stdout(sys.stderr):
        result = build(**item["params"], **bindings)
    if result is None:
        raise ValueError("Component builder returned no object")
    return result


class RegisteredNetwork(nn.Module):
    """Adapt B or B × 1 EOL outputs for training and export."""

    def __init__(self, model: nn.Module):
        super().__init__()
        if not isinstance(model, nn.Module):
            raise TypeError("Registered model must be a torch.nn.Module")
        self.network = model
        self.mask = (
            "curve_attn_mask" in inspect.signature(model.forward).parameters
        )

    def forward(self, signals: torch.Tensor) -> torch.Tensor:
        if self.mask:
            values = self.network(signals, signals.new_ones(signals.shape[:2]))
        else:
            values = self.network(signals)
        if values.ndim == 2 and values.shape[-1] == 1:
            values = values.squeeze(-1)
        if values.ndim != 1 or values.shape[0] != signals.shape[0]:
            raise ValueError("EOL model must return one value per battery")
        return values

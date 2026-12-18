"""Cycle projection with fixed weights and a bounded observation window."""

import json
import math
from pathlib import Path

import torch
from torch import nn
from torch.nn import functional as F


class ResidualMLP(nn.Module):
    def __init__(self, width: int, inner: int, dropout: float):
        super().__init__()
        self.transform = nn.Sequential(
            nn.Linear(width, inner),
            nn.ReLU(),
            nn.Dropout(dropout),
            nn.Linear(inner, width),
            nn.Dropout(dropout),
        )
        self.norm = nn.LayerNorm(width)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.norm(x + self.transform(x))


def _blocks(config: dict, depth: int) -> nn.Sequential:
    return nn.Sequential(
        *(
            ResidualMLP(
                config["width"], config["inner_width"], config["dropout"]
            )
            for _ in range(depth)
        )
    )


class CycleProjection(nn.Module):
    """Encode voltage, C-rate and relative capacity within each cycle."""

    def __init__(self, config: dict):
        super().__init__()
        width = config["width"]
        self.cycles = nn.Sequential(
            nn.Flatten(start_dim=2),
            nn.Linear(3 * config["points_per_cycle"], width),
            _blocks(config, config["cycle_layers"]),
        )
        self.sequence: nn.Module
        self.head: nn.Linear

    def forward(self, signals: torch.Tensor) -> torch.Tensor:
        return self.head(self.sequence(self.cycles(signals))).squeeze(-1)


class WindowFlatten(nn.Flatten):
    """Pad the source projection after encoding visible cycles only."""

    def __init__(self, capacity: int, config: dict):
        super().__init__()
        self.padding = (capacity - config["early_cycles"]) * config["width"]

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        encoded = super().forward(x)
        if not self.padding:
            return encoded
        return F.pad(encoded, (0, self.padding))


def _capacity(config: dict) -> int:
    visible = config["early_cycles"]
    cycles = config.get("source_cycles", visible)
    if not 1 <= visible <= cycles <= 200:
        raise ValueError("Invalid observation window")
    return cycles


class CPMLP(CycleProjection):
    def __init__(self, config: dict):
        super().__init__(config)
        width = config["width"]
        cycles = _capacity(config)
        self.sequence = nn.Sequential(
            WindowFlatten(cycles, config),
            nn.Linear(width * cycles, width),
            _blocks(config, config["sequence_layers"]),
            nn.ReLU(),
        )
        self.head = nn.Linear(width, 1)


class Position(nn.Module):
    def __init__(self, cycles: int, width: int):
        super().__init__()
        offset = torch.arange(cycles)[:, None]
        frequency = torch.exp(
            -math.log(10000) * torch.arange(0, width, 2) / width
        )
        angles = offset * frequency
        encoding = torch.stack((angles.sin(), angles.cos()), dim=-1)
        self.register_buffer("encoding", encoding.view(1, cycles, width))

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return x + self.encoding[:, : x.shape[1]]


class CPTransformer(CycleProjection):
    def __init__(self, config: dict):
        super().__init__(config)
        width = config["width"]
        cycles = _capacity(config)
        self.sequence = nn.Sequential(
            Position(cycles, width),
            *(
                nn.TransformerEncoderLayer(
                    width,
                    config["attention_heads"],
                    config["inner_width"],
                    config["dropout"],
                    batch_first=True,
                )
                for _ in range(config["sequence_layers"])
            ),
            nn.Dropout(config["dropout"]),
            WindowFlatten(cycles, config),
        )
        self.head = nn.Linear(width * cycles, 1)


_networks = {net.__name__: net for net in (CPMLP, CPTransformer)}


def check_catalog() -> None:
    """Detect a missing built-in during provisioning, before accepting jobs."""
    path = Path(__file__).with_name("catalog.json")
    catalog = json.loads(path.read_text(encoding="utf-8"))
    if not catalog or catalog.keys() != _networks.keys():
        raise ValueError("Built-in model catalog differs from implementations")


def build_model(config: dict) -> nn.Module:
    if config.get("extensions", {}).get("model") is not None:
        from batteryland_compute.models.extensions import (
            RegisteredNetwork,
            create,
        )

        return RegisteredNetwork(create(config, "model"))
    return _networks[config["model"]](config)

"""ONNX export bundle entry point: build the service from host ports."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from batteryland.bundles.host import HostPorts
from batteryland.bundles.loader import load_module


def create_service(ports: HostPorts) -> Any:
    service = load_module(
        Path(__file__).with_name("service.py"),
        root=Path(__file__).resolve().parents[1],
    )
    return service.ModelExportService(ports)

"""Compatibility shim for the ONNX exporter moved to a first-party bundle.

The implementation now lives in
``batteryland/bundles/first_party/onnx_export/1.0.0/backend/service.py``.  This
module keeps the old import path working for one version, including the legacy
constructor shape used by tests and sidecar callers, and is the one place that
still builds the narrow host adapters from the old application-service
arguments.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from batteryland.bundles.host import (
    ArtifactDownloadsAdapter,
    BundleReadsAdapter,
    CheckpointBundlesAdapter,
    ExportHostSettings,
    ExportProviderAdapter,
    HostPorts,
    TrainingRuntimeAdapter,
)
from batteryland.bundles.loader import load_module
from batteryland.config import Settings
from batteryland.db.contracts import UnitOfWorkFactory
from batteryland.experiments.training.runtime import TrainingRuntime
from batteryland.storage.roots import StorageRoots

_BUNDLE = Path(__file__).resolve().parents[3] / "bundles" / "first_party"
_SERVICE_PATH = _BUNDLE / "onnx_export" / "1.0.0" / "backend" / "service.py"
_ENTRY_PATH = _SERVICE_PATH.with_name("entry.py")

_ENTRY = load_module(_ENTRY_PATH, "batteryland_onnx_export_entry")
_SERVICE = load_module(_SERVICE_PATH, "batteryland_onnx_export_service")

PRECISIONS = _SERVICE.PRECISIONS
WEIGHT_SUFFIXES = _SERVICE.WEIGHT_SUFFIXES
LOGGER = _SERVICE.LOGGER
INFER_SCRIPT = _SERVICE.INFER_SCRIPT
export_digest = _SERVICE.export_digest
archive_configuration = _SERVICE.archive_configuration
_safe_name = _SERVICE._safe_name
_sha256 = _SERVICE._sha256
_read_json = _SERVICE._read_json
_shape_text = _SERVICE._shape_text
_readme = _SERVICE._readme


def _build_ports(
    settings: Settings,
    roots: StorageRoots,
    units: UnitOfWorkFactory,
    artifacts: Any,
    checkpoints: Any,
    provider: Any,
) -> HostPorts:
    """Narrow the host arguments to the surface the bundle is allowed to use."""
    return HostPorts(
        settings=ExportHostSettings.from_settings(settings),
        roots=roots,
        reads=BundleReadsAdapter(units),
        artifacts=ArtifactDownloadsAdapter(artifacts),
        checkpoints=None if checkpoints is None else CheckpointBundlesAdapter(checkpoints),
        provider=ExportProviderAdapter(provider),
        runtime=TrainingRuntimeAdapter(TrainingRuntime(settings.training_python)),
    )


class ModelExportService(_SERVICE.ModelExportService):  # type: ignore[misc]
    """The moved service plus the one-version legacy constructor bridge."""

    def __init__(
        self,
        settings: Settings | None = None,
        units: UnitOfWorkFactory | None = None,
        artifacts: Any = None,
        checkpoints: Any = None,
        *,
        provider: Any = None,
        ports: HostPorts | None = None,
    ) -> None:
        if ports is None:
            if settings is None or units is None or artifacts is None or provider is None:
                raise TypeError("ModelExportService requires HostPorts or legacy arguments")
            ports = _build_ports(
                settings,
                StorageRoots(settings.data_dir),
                units,
                artifacts,
                checkpoints,
                provider,
            )
        super().__init__(ports)


def create_model_export_service(
    settings: Settings,
    roots: StorageRoots,
    units: UnitOfWorkFactory,
    artifacts: Any,
    checkpoints: Any,
    *,
    provider: Any,
) -> Any:
    """Build the bundle service for the container from narrowed host ports."""
    ports = _build_ports(settings, roots, units, artifacts, checkpoints, provider)
    return _ENTRY.create_service(ports)


__all__ = [
    "INFER_SCRIPT",
    "LOGGER",
    "PRECISIONS",
    "WEIGHT_SUFFIXES",
    "ModelExportService",
    "create_model_export_service",
    "export_digest",
]

"""Import-safe host side of the ONNX export capability.

The implementation lives in
``batteryland/bundles/first_party/onnx_export/<version>/backend``.  Nothing in
this module imports or executes bundle code: importers (the container, API
dependencies and routes) only see the narrow port, the host-adapter builder and
the factory below.  The factory resolves the active installed host-runtime
bundle at composition time and fails closed when that bundle is unavailable.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Protocol, cast

from batteryland.bundles.host import (
    ArtifactDownloadsAdapter,
    BundleReadsAdapter,
    CheckpointBundlesAdapter,
    ExportHostSettings,
    ExportProviderAdapter,
    HostPorts,
    TrainingRuntimeAdapter,
)
from batteryland.bundles.loader import load_entry
from batteryland.bundles.manifest import BundleManifest, manifest_sha256
from batteryland.bundles.registry import ONNX_EXPORT_ID, first_party_manifests
from batteryland.bundles.service import BundleService
from batteryland.bundles.verify import verify_bundle
from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.db.contracts import UnitOfWorkFactory
from batteryland.experiments.training.runtime import TrainingRuntime
from batteryland.storage.roots import StorageRoots

UNAVAILABLE_MESSAGE = "模型导出捆绑包未启用或不可用"


class ModelExportPort(Protocol):
    """The only export surface HTTP routes and dependencies may rely on."""

    def export(self, experiment_id: str, precision: str = "fp32") -> tuple[Path, str]: ...

    def lease(self, path: Path) -> None: ...

    def release(self, path: Path) -> None: ...

    def close(self) -> None: ...


def build_host_ports(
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


# One explicit map from a host-runtime bundle id to the host ports it receives.
# Adding another in-process capability is a reviewed code change, never a loop
# over installed rows.
HOST_RUNTIME_PORTS_BUILDERS: dict[str, Any] = {
    ONNX_EXPORT_ID: build_host_ports,
}


def _unavailable() -> DomainError:
    return DomainError("provider_unavailable", UNAVAILABLE_MESSAGE)


def _require_callable(service: object) -> ModelExportPort:
    for name in ("export", "lease", "release", "close"):
        if not callable(getattr(service, name, None)):
            raise _unavailable()
    return cast(ModelExportPort, service)


def _matching_manifest(root: Path, identity: str, version: str) -> tuple[Path, BundleManifest]:
    """Return the single packaged directory whose manifest is this version."""
    matches = [
        (directory, manifest)
        for directory, manifest in first_party_manifests(root)
        if manifest.id == identity and manifest.version == version
    ]
    if len(matches) != 1:
        raise _unavailable()
    directory, manifest = matches[0]
    try:
        trusted_root = Path(root).resolve(strict=True)
        bundle_root = Path(directory).resolve(strict=True)
    except OSError as exc:
        raise _unavailable() from exc
    if not bundle_root.is_dir() or not bundle_root.is_relative_to(trusted_root):
        raise _unavailable()
    return bundle_root, manifest


def resolve_host_runtime_service(
    identity: str,
    settings: Settings,
    roots: StorageRoots,
    units: UnitOfWorkFactory,
    artifacts: Any,
    checkpoints: Any,
    *,
    provider: Any,
    first_party_root: Path,
) -> ModelExportPort:
    """Load the active, verified first-party host bundle for ``identity``.

    Only rows registered from the packaged first-party tree are eligible.  The
    row's ``source_ref`` is deliberately ignored: the directory is found by
    scanning the packaged root for exactly one matching manifest, then all of
    :meth:`BundleService._trusted_bundle`'s containment, digest, checksum and
    verification rules apply before any bundle code is executed.
    """
    builder = HOST_RUNTIME_PORTS_BUILDERS.get(identity)
    if builder is None:
        raise _unavailable()

    with units() as unit:
        row = unit.bundles.active(identity)
    if row is None or not row.get("enabled") or row.get("source") != "first_party":
        raise _unavailable()

    version = str(row.get("version") or "")
    root = Path(first_party_root)
    directory, manifest = _matching_manifest(root, identity, version)

    service = BundleService(units, roots.bundles, trusted_ui_root=root)
    # Ignore any stored directory reference; the packaged scan above already
    # fixed the one directory this identity/version may execute from.
    trusted = service._trusted_bundle({**row, "source_ref": None})
    if trusted is None or trusted.directory != directory:
        raise _unavailable()
    if trusted.manifest.id != identity or trusted.manifest.version != version:
        raise _unavailable()
    if trusted.manifest.checksums is None:
        raise _unavailable()
    try:
        actual_digest = manifest_sha256(directory)
    except OSError as exc:
        raise _unavailable() from exc
    if actual_digest != str(row.get("manifest_sha256") or ""):
        raise _unavailable()
    if not verify_bundle(directory).ok:
        raise _unavailable()
    backend = manifest.backend
    if backend is None or backend.runtime != "host":
        raise _unavailable()

    ports = builder(
        settings,
        roots,
        units,
        artifacts,
        checkpoints,
        provider=provider,
    )
    try:
        loaded = load_entry(
            directory,
            backend.entry,
            ports,
            trusted_root=root,
        )
    except DomainError:
        raise
    except Exception as exc:
        raise _unavailable() from exc
    return _require_callable(loaded)


def create_model_export_service(
    settings: Settings,
    roots: StorageRoots,
    units: UnitOfWorkFactory,
    artifacts: Any,
    checkpoints: Any,
    *,
    provider: Any,
    first_party_root: Path | None = None,
) -> ModelExportPort:
    """Build the active host-runtime export service for the container."""
    from batteryland.bundles.host import PACKAGED_FIRST_PARTY_ROOT

    root = Path(first_party_root) if first_party_root is not None else PACKAGED_FIRST_PARTY_ROOT
    return resolve_host_runtime_service(
        ONNX_EXPORT_ID,
        settings,
        roots,
        units,
        artifacts,
        checkpoints,
        provider=provider,
        first_party_root=root,
    )


__all__ = [
    "HOST_RUNTIME_PORTS_BUILDERS",
    "ModelExportPort",
    "UNAVAILABLE_MESSAGE",
    "build_host_ports",
    "create_model_export_service",
    "resolve_host_runtime_service",
]

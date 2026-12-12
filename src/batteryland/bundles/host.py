"""Narrow host ports injected into trusted first-party bundle code.

First-party bundles run in the backend process, but they must not import the
composition root or the application services directly.  The composition root
builds one :class:`HostPorts` value per bundle and passes it to the bundle's
entry point; the protocols and adapters below are the only host surface such a
bundle sees.

The value carries a frozen configuration snapshot, managed storage roots, one
read-only data-access factory, an artifact downloader, a checkpoint-file
resolver, provider facts and the training-interpreter environment.  It never
carries the application settings object, a database session, a unit-of-work
factory, an operator secret or a service that could perform writes.
"""

from __future__ import annotations

from collections.abc import Generator
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from batteryland.config import Settings
from batteryland.db.contracts import Record, UnitOfWork, UnitOfWorkFactory
from batteryland.storage.roots import StorageRoots

# The packaged first-party bundles are trusted repository code.  Installed
# bundles under ``<data dir>/bundles`` never become trusted through this path.
PACKAGED_FIRST_PARTY_ROOT = Path(__file__).resolve().parent / "first_party"


class ArtifactDownloadsPort(Protocol):
    """The one managed-artifact operation the ONNX exporter needs."""

    def download(self, identity: str) -> tuple[Path, str]: ...


class CheckpointFilesPort(Protocol):
    """Resolve a file inside a managed checkpoint bundle."""

    def resolve(self, relative_key: str) -> Path: ...


class CheckpointBundlesPort(Protocol):
    """The checkpoint service surface the ONNX exporter reads."""

    @property
    def files(self) -> CheckpointFilesPort: ...


class ExportProviderPort(Protocol):
    """Provider facts the export worker launch depends on."""

    def revision(self) -> str: ...

    def export_script(self) -> Path: ...


class TrainingRuntimePort(Protocol):
    """The training interpreter environment without importing training code."""

    def environment(self, overrides: dict[str, str]) -> dict[str, str]: ...


class ExportReadPort(Protocol):
    """Read-only experiment data the ONNX exporter is allowed to request.

    These are exactly the repository reads the bundle performs.  The port has
    no session, no unit of work and no write method.
    """

    def experiment(self, identity: str) -> Record: ...

    def validated_input(self, identity: str) -> Record: ...

    def artifact_files(self, identity: str) -> list[Record]: ...

    def execution(self, identity: str) -> Record: ...

    def checkpoint_bundle(self, identity: str) -> Record | None: ...


class ExportReadsPort(Protocol):
    """Open one read-only experiment-data scope."""

    def __call__(self) -> AbstractContextManager[ExportReadPort]: ...


@dataclass(frozen=True)
class ExportHostSettings:
    """Immutable snapshot of every configuration value the exporter may read.

    ``validation_secret`` and all other settings fields are deliberately absent
    from this snapshot.
    """

    export_ttl_seconds: int
    export_max_bytes: int
    provider_root: Path
    data_dir: Path
    source_roots: dict[str, Path]
    training_python: Path

    @classmethod
    def from_settings(cls, settings: Settings) -> ExportHostSettings:
        """Copy only the exporter's fields out of the application settings."""
        return cls(
            export_ttl_seconds=settings.export_ttl_seconds,
            export_max_bytes=settings.export_max_bytes,
            provider_root=settings.provider_root,
            data_dir=settings.data_dir,
            source_roots=dict(settings.source_roots),
            training_python=settings.training_python,
        )


class _ExportReadAdapter:
    """One unit of work narrowed to the exporter's read operations."""

    __slots__ = ("_unit",)

    def __init__(self, unit: UnitOfWork) -> None:
        self._unit = unit

    def experiment(self, identity: str) -> Record:
        return self._unit.experiments.get(identity)

    def validated_input(self, identity: str) -> Record:
        return self._unit.validated_inputs.get(identity)

    def artifact_files(self, identity: str) -> list[Record]:
        return self._unit.artifacts.for_experiment(identity)

    def execution(self, identity: str) -> Record:
        return self._unit.experiments.execution(identity)

    def checkpoint_bundle(self, identity: str) -> Record | None:
        return self._unit.checkpoints.for_experiment(identity)


class BundleReadsAdapter:
    """Build the narrow read surface around a host unit-of-work factory."""

    __slots__ = ("_units",)

    def __init__(self, units: UnitOfWorkFactory) -> None:
        self._units = units

    @contextmanager
    def __call__(self) -> Generator[ExportReadPort]:
        with self._units() as unit:
            yield _ExportReadAdapter(unit)


class ArtifactDownloadsAdapter:
    """Expose only ``download`` from the artifact service."""

    __slots__ = ("_artifacts",)

    def __init__(self, artifacts: ArtifactDownloadsPort) -> None:
        self._artifacts = artifacts

    def download(self, identity: str) -> tuple[Path, str]:
        return self._artifacts.download(identity)


class CheckpointFilesAdapter:
    """Expose only ``resolve`` from the checkpoint file store."""

    __slots__ = ("_files",)

    def __init__(self, files: CheckpointFilesPort) -> None:
        self._files = files

    def resolve(self, relative_key: str) -> Path:
        return self._files.resolve(relative_key)


class CheckpointBundlesAdapter:
    """Expose only checkpoint bundle files from the checkpoint service."""

    __slots__ = ("_files",)

    def __init__(self, bundles: CheckpointBundlesPort) -> None:
        self._files = CheckpointFilesAdapter(bundles.files)

    @property
    def files(self) -> CheckpointFilesPort:
        return self._files


class ExportProviderAdapter:
    """Expose only the provider facts the exporter needs."""

    __slots__ = ("_provider",)

    def __init__(self, provider: ExportProviderPort) -> None:
        self._provider = provider

    def revision(self) -> str:
        return self._provider.revision()

    def export_script(self) -> Path:
        return self._provider.export_script()


class TrainingRuntimeAdapter:
    """Expose only the training-interpreter environment builder."""

    __slots__ = ("_runtime",)

    def __init__(self, runtime: TrainingRuntimePort) -> None:
        self._runtime = runtime

    def environment(self, overrides: dict[str, str]) -> dict[str, str]:
        return self._runtime.environment(overrides)


@dataclass(frozen=True)
class HostPorts:
    """Everything a trusted first-party bundle may use from the host.

    The value is deliberately narrow at its declared API: a bundle receives an
    immutable settings snapshot, managed roots, a read-only data factory,
    narrowed service adapters and the training runtime, and it cannot call the
    application services' public write APIs through this surface.  It is not a
    sandbox: under the documented in-process first-party trust model the
    adapters keep private references to their host services and ``roots``
    names data-directory paths, so reviewed bundle code could still introspect
    them or use those paths.  Trust comes from reviewing the packaged tree, not
    from process isolation.
    """

    settings: ExportHostSettings
    roots: StorageRoots
    reads: ExportReadsPort
    artifacts: ArtifactDownloadsPort
    checkpoints: CheckpointBundlesPort | None
    provider: ExportProviderPort
    runtime: TrainingRuntimePort

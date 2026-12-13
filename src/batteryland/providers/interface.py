"""The only training-provider interface the backend core is allowed to use.

Everything DeepPlatform-specific lives under ``batteryland.providers``.  The
core composes one provider through :mod:`batteryland.providers.registry` and
talks to it through this protocol; when the provider changes, only the plugin
package changes.  Methods that return records use the framework-agnostic types
from :mod:`batteryland.providers.records`.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Protocol, runtime_checkable

from batteryland.common.types import Record
from batteryland.providers.data_formats import ProviderDataFormats
from batteryland.providers.features import ModelFeatures
from batteryland.providers.federated import FederatedServer, FederatedSupport
from batteryland.providers.records import (
    Decision,
    PreparedRun,
    ProcessReceipt,
    ProviderFacts,
    TaskDescriptor,
)


@runtime_checkable
class TrainingProvider(Protocol):
    """Plugin surface consumed by the core services, routes and scheduler."""

    @property
    def runtime(self) -> Path:
        """The revision-scoped runtime the provider seeds and executes in."""
        ...

    def revision(self) -> str:
        """The pinned provider revision string recorded in receipts."""
        ...

    def facts(self) -> ProviderFacts:
        """Name and revision for the startup facts block and diagnostics."""
        ...

    def identity(self) -> str:
        """Verify the provider content and return its pinned revision."""
        ...

    def environment(self) -> dict[str, str]:
        """Environment variables every provider subprocess must inherit."""
        ...

    def start(self) -> None:
        """Start background work after the container has been composed."""
        ...

    def prune_runtime(self, keep: set[str]) -> list[str]:
        """Remove runtime revisions that are no longer needed.

        Revisions are retained when they are the active revision, in ``keep`` or
        the previous revision still needed for uploaded-source migration.  The
        removed revision identifiers are returned; a provider that manages no
        runtimes returns an empty list.
        """
        ...

    def close(self) -> None:
        """Stop background work before the database is disposed."""
        ...

    def config_schema(self) -> Record:
        """Return the provider's configuration JSON Schema."""
        ...

    def tasks(self) -> list[Record]:
        """Return every task constructor schema registered by the provider."""
        ...

    def components(self, scope: str | None = None) -> list[Record]:
        """Return the component catalog, optionally restricted to one scope."""
        ...

    def update(self, scope: str, name: str, filename: str, content: bytes) -> Record:
        """Replace one uploaded component source."""
        ...

    def delete_uploaded(self, relative_path: str) -> None:
        """Remove one uploaded component source from the runtime."""
        ...

    def schema(self, scope: str, name: str) -> Record:
        """Return one component's constructor schema."""
        ...

    def upload(self, scope: str, filename: str, content: bytes) -> Record:
        """Install one uploaded component source."""
        ...

    def validate_structure(self, config: Record) -> Record:
        """Ask the provider's warm interpreter whether the config is valid."""
        ...

    def inspect_checkpoint(self, weights_path: Path) -> Record:
        """Describe a checkpoint weights file."""
        ...

    def check_checkpoint(self, config: Record, weights_path: Path) -> Record:
        """Compare a configuration's model with checkpoint weights."""
        ...

    def write_pretrain(self, source: Path, target: Path) -> Record:
        """Prepare a checkpoint directory for a fine-tuning run."""
        ...

    def prepare(self, materialized: Record) -> PreparedRun:
        """Prepare one materialized experiment inside the provider runtime."""
        ...

    def prepare_federated_client(self, request: Record) -> Record:
        """Prepare one federated client's private run directory.

        The request names the room's prepared directory, the client's own
        directory and the platform's resolved resources for the client's split.
        The result carries the data environment the client process receives.
        """
        ...

    def attach_federated_server(self, server: Callable[[], FederatedServer | None]) -> None:
        """Hand over the platform's federated server process.

        A federated spawn reads the server address and the operator token from
        it when it starts a room controller.
        """
        ...

    def spawn(self, prepared: PreparedRun) -> ProcessReceipt:
        """Start the prepared process and return its ownership receipt."""
        ...

    def observe(self, receipt: ProcessReceipt) -> Record:
        """Observe a previously started process."""
        ...

    def signal(self, receipt: ProcessReceipt, stage: str) -> Record:
        """Send ``interrupt``, ``terminate`` or ``kill`` to a process group."""
        ...

    # ---- policy the core used to import from the provider package ----

    def normalize_config(self, config: Record) -> Record:
        """Rewrite provider-retired names before validation and storage."""
        ...

    def task_descriptor(self, task_type: str | None) -> TaskDescriptor:
        """Translate one provider task name to platform semantics."""
        ...

    def task_for(self, config: Record) -> TaskDescriptor:
        """Translate the task named by a configuration to platform semantics."""
        ...

    def managed_split_factories(self) -> frozenset[str]:
        """Lowercase factory types whose ``split_file`` is platform-managed."""
        ...

    def evaluate(self, config: Record, split: Record) -> Decision:
        """Evaluate the factory and split rules for validation and submission."""
        ...

    def structure_config(self, config: Record) -> Record:
        """Return the config shape accepted by ``validate_structure``."""
        ...

    def bind_managed_split(self, config: Record, split_file: Path) -> Record:
        """Return a copy with the platform-managed split file injected."""
        ...

    def normalize_claimed_versions(
        self, versions: list[str], components: list[Record]
    ) -> list[str]:
        """Translate receipt component versions issued before a rename."""
        ...

    def export_script(self) -> Path:
        """Path of the worker the export service runs in the training interpreter."""
        ...

    # ---- provider-owned data and model formats ----

    def data_formats(self) -> ProviderDataFormats:
        """Return the split and label format capability used by the dataset core."""
        ...

    def model_features(self) -> ModelFeatures:
        """Return the model-source and embedding-worker capability."""
        ...

    # ---- optional federated-training capability ----

    def federated_support(self) -> FederatedSupport | None:
        """Return federated strategy support, or ``None`` without a runner."""
        ...

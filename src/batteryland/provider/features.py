"""Provider-owned model-source and feature-extraction capability.

Domain-shift analysis needs model source files from a training framework, but
the orchestration, cache and analysis stay in the core.  A provider implements
:class:`ModelFeatures` to locate its source layout, describe architectures,
resolve parameters and run its embedding worker in the training interpreter.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol, runtime_checkable

from batteryland.common.types import Record


@dataclass(frozen=True, slots=True)
class ModelSource:
    """Locations of a framework's model modules and curve loader."""

    root: Path
    models: Path
    loader: Path


@dataclass(frozen=True, slots=True)
class ModelSpecification:
    """One resolved architecture, module and normalised parameter set."""

    model_type: str
    model_module: str
    parameters: Record
    source_sha256: str


@runtime_checkable
class ModelFeatures(Protocol):
    """Model-source capability consumed by ``analysis.domain_shift``."""

    def source(self, root: Path) -> ModelSource:
        """Locate and validate the model source tree rooted at ``root``.

        Raises:
            DomainError: Model source files cannot be found under ``root``.
        """
        ...

    def architectures(self, source: ModelSource) -> list[Record]:
        """Describe the architectures available in one source tree."""
        ...

    def specification(
        self,
        source: ModelSource,
        model_type: str,
        parameters: Record,
        *,
        fill_defaults: bool,
    ) -> ModelSpecification:
        """Resolve one architecture and validate its parameters.

        Args:
            source: A tree previously returned by :meth:`source`.
            model_type: The configured architecture name.
            parameters: Caller-supplied parameters.
            fill_defaults: Merge provider defaults before validation (a direct
                architecture request); saved experiments already carry theirs.

        Raises:
            DomainError: The architecture or its parameters are unsupported.
        """
        ...

    def run(
        self,
        request: Record,
        progress: Callable[[int, int, str], None],
    ) -> Record:
        """Run the provider's embedding worker and report structured progress.

        The result contains ``built``, ``failed`` and ``total`` keys.
        """
        ...

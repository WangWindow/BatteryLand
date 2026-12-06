"""Warm-provider requests: configuration schema, validation and checkpoints."""

import threading
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import cast

from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.db.contracts import Record
from batteryland.experiments.training.runtime import TrainingRuntime
from batteryland.providers.deeplatform.provider import operations
from batteryland.providers.deeplatform.validation_worker import ValidationWorker


class ProviderValidation:
    """Requests answered by the warm ``bridge.py --serve`` interpreter."""

    def __init__(
        self,
        settings: Settings,
        *,
        runtime_root: Path,
        provider_commit: str,
        worker: TrainingRuntime,
        control: Callable[..., object],
        identity: Callable[[], str],
        ensure_runtime: Callable[[], None],
        component_fingerprint: Callable[[], str],
        validation_worker: Callable[[], ValidationWorker],
    ) -> None:
        self.settings = settings
        self.runtime_root = runtime_root
        self.provider_commit = provider_commit
        self.worker = worker
        self.control = control
        self.identity = identity
        self.ensure_runtime = ensure_runtime
        self.component_fingerprint = component_fingerprint
        self.validation_worker = validation_worker
        self._config_schema_lock = threading.Lock()
        self._config_schema_snapshot: (
            tuple[tuple[str, str, tuple[tuple[str, str], ...]], Record] | None
        ) = None

    def invalidate(self) -> None:
        with self._config_schema_lock:
            self._config_schema_snapshot = None

    @staticmethod
    def _config_schema_key(
        commit: str, fingerprint: str, runtime: dict[str, str]
    ) -> tuple[str, str, tuple[tuple[str, str], ...]]:
        return (commit, fingerprint, tuple(sorted(runtime.items())))

    def config_schema(self) -> Record:
        """Generate the provider configuration schema in the warm runtime."""
        self.ensure_runtime()
        commit = self.identity()
        expected_runtime = self.worker.identity()
        key = self._config_schema_key(commit, self.component_fingerprint(), expected_runtime)
        with self._config_schema_lock:
            cached = self._config_schema_snapshot
            if cached is not None and cached[0] == key:
                return deepcopy(cached[1])
        request = self._request(operations.CONFIG_SCHEMA)
        response = self.validation_worker().request(request, provider_commit=commit)
        data = self._checked_response(response, expected_runtime)
        if not isinstance(data, dict) or data.get("$schema") != (
            "http://json-schema.org/draft-07/schema#"
        ):
            raise DomainError("provider_unavailable", "Provider configuration schema is invalid")
        with self._config_schema_lock:
            self._config_schema_snapshot = (key, data)
        return deepcopy(data)

    def validate_structure(self, config: Record) -> Record:
        """Ask the warm provider worker to check a complete user configuration."""
        self.ensure_runtime()
        commit = self.identity()
        expected_runtime = self.worker.identity()
        request = self._request(operations.VALIDATE) | {"config": config}
        response = self.validation_worker().request(request, provider_commit=commit)
        return cast(Record, self._checked_response(response, expected_runtime))

    def inspect_checkpoint(self, weights_path: Path) -> Record:
        """Load weights in the training interpreter and describe their tensors."""
        self.ensure_runtime()
        self.identity()
        return cast(
            Record,
            self.control(operations.INSPECT_CHECKPOINT, {"weights_path": str(weights_path)}),
        )

    def check_checkpoint(self, config: Record, weights_path: Path) -> Record:
        """Compare the configured model structure with a weights bundle."""
        self.ensure_runtime()
        commit = self.identity()
        expected_runtime = self.worker.identity()
        request = self._request(operations.CHECK_CHECKPOINT) | {
            "config": config,
            "weights_path": str(weights_path),
        }
        response = self.validation_worker().request(request, provider_commit=commit)
        return cast(Record, self._checked_response(response, expected_runtime))

    def write_pretrain(self, source: Path, target: Path) -> Record:
        """Convert a PyTorch state dict to safetensors in the training interpreter."""
        self.ensure_runtime()
        self.identity()
        return cast(
            Record,
            self.control(operations.WRITE_PRETRAIN, {"source": str(source), "target": str(target)}),
        )

    def _request(self, operation: str) -> Record:
        return {
            "schema_version": 1,
            "operation": operation,
            "provider_root": str(self.settings.provider_root.resolve()),
            "runtime_root": str(self.runtime_root),
        }

    @staticmethod
    def _checked_response(response: object, expected_runtime: dict[str, str]) -> object:
        if not isinstance(response, dict) or response.get("runtime") != expected_runtime:
            raise DomainError(
                "provider_unavailable",
                "Worker environment does not match the selected environment",
            )
        if not response.get("ok"):
            error = response.get("error", {})
            raise DomainError(
                error.get("symbol", "provider_unavailable"),
                error.get("message", "Training control failed"),
            )
        return response["data"]

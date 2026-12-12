"""Run one component or execution operation in the selected interpreter."""

import json
import os
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

from batteryland.common.environment import scrub_environment
from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.db.contracts import Record
from batteryland.experiments.training.runtime import TrainingRuntime
from batteryland.providers.deeplatform.provider import operations


class ControlChannel:
    """The JSON subprocess protocol shared with the standalone bridge."""

    def __init__(
        self,
        settings: Settings,
        *,
        runtime_root: Path,
        bridge_path: Path,
        worker: TrainingRuntime,
        environment: Callable[[], dict[str, str]],
        ensure_runtime: Callable[[], None],
        identity: Callable[[], str],
    ) -> None:
        self.settings = settings
        self.runtime_root = runtime_root
        self.bridge_path = bridge_path
        self.worker = worker
        self.environment = environment
        self.ensure_runtime = ensure_runtime
        self.identity = identity

    def run(self, operation: str, arguments: Record, *, verify: bool = True) -> object:
        self.ensure_runtime()
        if verify:
            self.identity()
        static = operation in operations.STATIC_OPERATIONS
        expected_runtime = (
            {
                "executable": sys.executable,
                "prefix": sys.prefix,
                "python_version": sys.version.split()[0],
            }
            if static
            else self.worker.identity()
        )
        request = {
            "schema_version": 1,
            "operation": operation,
            "provider_root": str(self.settings.provider_root.resolve()),
            "runtime_root": str(self.runtime_root),
        } | arguments
        try:
            result = subprocess.run(
                [expected_runtime["executable"], str(self.bridge_path)],
                input=json.dumps(request, allow_nan=False),
                text=True,
                capture_output=True,
                timeout=120,
                env=(
                    scrub_environment(os.environ) | self.environment()
                    if static
                    else self.worker.environment(self.environment())
                ),
            )
            response = json.loads(result.stdout)
        except subprocess.TimeoutExpired as exc:
            raise DomainError(
                self._reconciliation_symbol(operation),
                "Training control operation timed out",
            ) from exc
        except (OSError, ValueError) as exc:
            raise DomainError(
                "provider_unavailable", "Training control response was unavailable"
            ) from exc
        if not isinstance(response, dict) or response.get("runtime") != expected_runtime:
            raise DomainError(
                self._reconciliation_symbol(operation),
                "Worker environment does not match the selected environment",
            )
        if not response.get("ok"):
            error = response.get("error", {})
            raise DomainError(
                error.get("symbol", "provider_unavailable"),
                error.get("message", "Training control failed"),
            )
        data = response["data"]
        if operation == operations.PREPARE and (
            not isinstance(data, dict) or data.get("runtime") != expected_runtime
        ):
            raise DomainError(
                "needs_reconciliation",
                "Prepared environment does not match the selected environment",
            )
        return data

    @staticmethod
    def _reconciliation_symbol(operation: str) -> str:
        return (
            "needs_reconciliation"
            if operation in operations.MUTATING_OPERATIONS
            else "provider_unavailable"
        )

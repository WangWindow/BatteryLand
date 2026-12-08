"""Provider validation and once-only process control in an isolated interpreter."""

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.datasets.descriptor import DatasetDescriptors
from batteryland.datasets.federated.service import FederatedSplitService
from batteryland.datasets.splits.service import SplitService
from batteryland.db.contracts import UnitOfWorkFactory
from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.experiments.components.service import ComponentService
from batteryland.experiments.results.storage import LocalResultFiles
from batteryland.experiments.training import execution, validation
from batteryland.experiments.training.materializer import ExecutionMaterializer
from batteryland.experiments.training.receipts import (
    ExecutionReceiptReconciler,
    ReceiptReconciliation,
)
from batteryland.experiments.training.resources import BatteryFileResolver
from batteryland.provider.interface import TrainingProvider
from batteryland.storage.roots import StorageRoots


@dataclass(frozen=True)
class StartCommand:
    experiment_id: str
    intent_id: str
    resolved_device: str
    config_text: str
    split_text: str
    split_id: str | None
    split_version: int | None
    receipt: dict[str, Any]
    checkpoint_id: str | None = None
    federated_split_id: str | None = None


class TrainingRunService:
    def __init__(
        self,
        settings: Settings,
        gateway: TrainingProvider,
        splits: SplitService,
        *,
        experiment_root: Path | None = None,
        storage_root: Path | None = None,
        checkpoints: CheckpointService | None = None,
        components: ComponentService | None = None,
        descriptors: DatasetDescriptors | None = None,
        federated_splits: FederatedSplitService | None = None,
        units: UnitOfWorkFactory | None = None,
    ) -> None:
        self.settings = settings
        self.gateway = gateway
        self.splits = splits
        self.federated_splits = federated_splits
        self.checkpoints = checkpoints
        self.components = components
        self.descriptors = descriptors
        self.units = units
        self.storage_root = (storage_root or settings.data_dir).resolve()
        self.roots = StorageRoots(self.storage_root, experiment_root)
        self.experiment_root = self.roots.experiments.resolve()
        self.materializer = ExecutionMaterializer(self.experiment_root, self.storage_root)
        self.files = LocalResultFiles(self.storage_root)
        self.file_resolver = BatteryFileResolver(settings.source_roots)

    def tasks(self) -> list[dict[str, Any]]:
        """Describe every registered task and the platform semantics it gets."""
        described = []
        for schema in self.gateway.tasks():
            name = schema.get("type")
            if not isinstance(name, str) or not name:
                continue
            kind = self.gateway.task_descriptor(name)
            described.append(
                {
                    "type": name,
                    "kind": kind.kind,
                    "requires_checkpoint": kind.requires_checkpoint,
                    "evaluation_only": kind.evaluation_only,
                    "schema": schema,
                }
            )
        support = self.gateway.federated_support()
        if support is not None:
            # The federated task is registered in-process by the runner and the
            # validation bridge, so the provider's task catalog never lists it.
            # The provider capability declares its name, schema and strategies.
            described.append(
                {
                    "type": support.task_type,
                    "kind": "federated",
                    "requires_checkpoint": False,
                    "evaluation_only": False,
                    "schema": support.parameters,
                    "federated": {
                        "runner": support.runner,
                        "strategies": [
                            {
                                "name": strategy.name,
                                "description": strategy.description,
                                "parameters": strategy.parameters,
                            }
                            for strategy in support.strategies
                        ],
                    },
                }
            )
        return described

    def config_schema(self) -> dict[str, Any]:
        return self.gateway.config_schema()

    def validate(
        self,
        config_text: str,
        split_id: str | None = None,
        split_version: int | None = None,
        checkpoint_id: str | None = None,
        federated_split_id: str | None = None,
    ) -> dict[str, Any]:
        return validation.validate(
            self,
            config_text,
            split_id,
            split_version,
            checkpoint_id,
            federated_split_id,
        )

    def _federated_binding(self, federated_split_id: str) -> dict[str, Any]:
        return validation.federated_binding(self, federated_split_id)

    def _checkpoint_validation(
        self,
        task: Any,
        config: dict[str, Any],
        checkpoint_id: str | None,
    ) -> tuple[bool, dict[str, Any] | None, dict[str, Any] | None, list[str]]:
        """Check an optional federated initial model or a required task checkpoint."""
        return validation.checkpoint_validation(self, task, config, checkpoint_id)

    def _resources(
        self,
        binding: dict[str, Any],
        experiment_id: str | None = None,
        config: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return validation.resolve_resources(self, binding, experiment_id, config)

    def start(self, body: StartCommand) -> dict[str, Any]:
        return execution.start(self, body)

    def _receipt(self, experiment_id: str) -> dict[str, Any]:
        value = self._stored_receipt(experiment_id, "process")
        if value is None:
            raise DomainError("needs_reconciliation", "No process receipt is available")
        return value

    def prepare_receipt(self, experiment_id: str) -> dict[str, Any] | None:
        """Read the prepare receipt, preferring the execution row over the journal."""
        return self._stored_receipt(experiment_id, "prepare")

    def _stored_receipt(self, experiment_id: str, stage: str) -> dict[str, Any] | None:
        """Read a receipt from the row first; the file covers the pre-event window."""
        value: dict[str, Any] | None = None
        if self.units is not None:
            with self.units() as unit:
                value = unit.experiments.stored_receipt(experiment_id, stage)
        if value is None:
            path = self.roots.input_file(experiment_id, f"{stage}-receipt.json")
            if path.is_file():
                value = json.loads(path.read_text())
        if value is None:
            return None
        if not isinstance(value, dict) or value.get("experiment_id") != experiment_id:
            raise DomainError("needs_reconciliation", "Execution receipt identity differs")
        return value

    def reconcile_receipts(self) -> ReceiptReconciliation:
        """Fill database receipts that a crash left only in the file journal."""
        if self.units is None:
            return ReceiptReconciliation()
        return ExecutionReceiptReconciler(self.units, self.materializer).reconcile()

    def status(self, experiment_id: str) -> dict[str, Any]:
        receipt = self._receipt(experiment_id)
        return {
            "experiment_id": experiment_id,
            "receipt": receipt,
            "observation": self.gateway.observe(receipt),
        }

    def stop(self, experiment_id: str, stage: str) -> dict[str, Any]:
        if stage not in {"interrupt", "terminate", "kill"}:
            raise DomainError("invalid_input", "Unknown stop stage")
        receipt = self._receipt(experiment_id)
        return {"experiment_id": experiment_id, "observation": self.gateway.signal(receipt, stage)}

    def outputs(self, experiment_id: str) -> dict[str, Any]:
        receipt = self._receipt(experiment_id)
        directory = receipt["directory_ref"]
        return {
            "experiment_id": experiment_id,
            "artifacts": self.files.scan(directory, not self.gateway.observe(receipt)["alive"]),
        }

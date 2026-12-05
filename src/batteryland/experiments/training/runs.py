"""DeepPlatform validation and once-only process control in an isolated interpreter."""

import fcntl
import json
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.datasets.splits.service import SplitService
from batteryland.experiments.receipt import issue_receipt, verify_receipt
from batteryland.experiments.results.storage import LocalResultFiles
from batteryland.experiments.training.gateway import DeeplatformGateway
from batteryland.experiments.training.materializer import ExecutionMaterializer, publish_file
from batteryland.experiments.training.paths import experiment_directory, storage_key
from batteryland.experiments.training.resources import BatteryFileResolver
from batteryland.experiments.training.split_support import (
    CUSTOM_BATTERY_FACTORY,
    battery_factory,
    execution_support,
)
from batteryland.experiments.validated import parse_inputs

CHECKPOINT_TASKS = frozenset({"batterylifeevaluate", "batterylifefinetune"})


def requires_checkpoint_binding(config: dict[str, Any]) -> bool:
    """Identify tasks that cannot run without a platform-managed checkpoint."""
    task = config.get("task")
    return isinstance(task, dict) and str(task.get("type", "")).casefold() in CHECKPOINT_TASKS


@dataclass(frozen=True)
class StartCommand:
    experiment_id: str
    intent_id: str
    resolved_device: str
    config_text: str
    split_text: str
    split_id: str
    split_version: int
    receipt: dict[str, Any]


class TrainingRunService:
    def __init__(
        self,
        settings: Settings,
        gateway: DeeplatformGateway,
        splits: SplitService,
        *,
        experiment_root: Path | None = None,
        storage_root: Path | None = None,
    ) -> None:
        self.settings = settings
        self.gateway = gateway
        self.splits = splits
        self.storage_root = (storage_root or settings.data_dir).resolve()
        self.experiment_root = (experiment_root or self.storage_root / "experiments").resolve()
        self.materializer = ExecutionMaterializer(self.experiment_root, self.storage_root)
        self.files = LocalResultFiles(self.storage_root)
        self.file_resolver = BatteryFileResolver(settings.source_roots)

    def validate(self, config_text: str, split_id: str, split_version: int) -> dict[str, Any]:
        binding = self.splits.execution_binding(split_id, split_version)
        split_text = json.dumps(binding["provider_split"], ensure_ascii=False)
        config, split = parse_inputs(config_text, split_text)
        commit = self.gateway.identity()
        provider = self.gateway.validate_structure(config)
        if not provider.get("valid"):
            raise DomainError("invalid_input", "Provider rejected the configuration")
        components = provider.get("components", [])
        versions = [
            f"{item['scope']}:{item['type']}:{item['source_hash']}"
            for item in components
            if isinstance(item, dict) and item.get("source_hash")
        ]
        supported, limitations = execution_support(config, split, self.gateway.runtime)
        if requires_checkpoint_binding(config):
            supported = False
            limitations = [*limitations, "checkpoint_task_not_supported"]
        try:
            self._resources(binding)
        except DomainError as error:
            supported = False
            code = (
                "ambiguous_member_file_names"
                if "disambiguate identical file names" in error.message
                else "source_files_missing_or_unreadable"
            )
            limitations = [*limitations, code]
        if not self.settings.validation_secret:
            raise DomainError("provider_unavailable", "Validation signing is not configured")
        receipt = issue_receipt(
            config_text,
            split_text,
            commit,
            versions,
            self.settings.validation_secret,
            execution_supported=supported,
            split_ref={"id": split_id, "version": split_version},
        )
        return {
            "valid": True,
            "config": config,
            "split": split,
            "split_text": split_text,
            "split_id": split_id,
            "split_version": split_version,
            "receipt": receipt,
            "execution_supported": supported,
            "limitations": limitations,
        }

    def _resources(
        self, binding: dict[str, Any], experiment_id: str | None = None
    ) -> dict[str, Any]:
        resolved = self.file_resolver.resolve_members(binding["members"])
        data_pool: Path | None = None
        if experiment_id is not None:
            data_pool = experiment_directory(self.experiment_root, experiment_id) / "data-pool"
            data_pool.mkdir(parents=True, exist_ok=True)
            if data_pool.is_symlink():
                raise DomainError("integration_precondition_failed", "Training data pool is unsafe")
            for battery in resolved["batteries"]:
                link = data_pool / battery["file_name"]
                source = Path(battery["source_path"])
                if link.is_symlink():
                    if link.resolve() != source:
                        raise DomainError(
                            "integration_precondition_failed",
                            "Training data pool member identity changed",
                        )
                elif link.exists():
                    raise DomainError(
                        "integration_precondition_failed", "Training data pool member is unsafe"
                    )
                else:
                    link.symlink_to(source)
        return {
            "kind": "train",
            "splits": {
                "split": {
                    "ref": {
                        "id": binding["split_id"],
                        "version": binding["split_version"],
                    },
                    "provider_split": binding["provider_split"],
                    "sources": binding["sources"],
                    **resolved,
                    "data_pool": str(data_pool) if data_pool else None,
                }
            },
        }

    def start(self, body: StartCommand) -> dict[str, Any]:
        claims = verify_receipt(
            body.receipt,
            body.config_text,
            body.split_text,
            self.settings.validation_secret,
            max_age_seconds=None,
            split_ref={"id": body.split_id, "version": body.split_version},
        )
        config, split = parse_inputs(body.config_text, body.split_text)
        if requires_checkpoint_binding(config):
            raise DomainError(
                "unsupported_capability", "This task requires managed checkpoint binding"
            )
        binding = self.splits.execution_binding(body.split_id, body.split_version)
        if json.dumps(binding["provider_split"], ensure_ascii=False) != body.split_text:
            raise DomainError(
                "invalid_input", "Validated split no longer matches its saved version"
            )
        current_components = self.gateway.components()
        supported, limitations = execution_support(config, split, self.gateway.runtime)
        if not claims["execution_supported"] or not supported:
            if "xq_dataset_factory_requires_builtin_split" in limitations:
                raise DomainError(
                    "unsupported_capability",
                    "BatteryLifeXQDateset does not yet support BatteryLand custom splits; "
                    "select a provider built-in split instead",
                )
            raise DomainError(
                "unsupported_capability", "Training components cannot execute this split"
            )
        requested = config["mate"]["device"]
        device = body.resolved_device
        if not device.startswith("cuda:") or not device[5:].isdigit():
            raise DomainError("unsupported_device", "Resolved device must be cuda:N")
        if requested != "auto" and requested != device:
            raise DomainError("unsupported_device", "Explicit CUDA device cannot be remapped")
        identity = str(body.experiment_id)
        intent = str(body.intent_id)
        directory = experiment_directory(self.experiment_root, identity) / "inputs"
        directory.mkdir(parents=True, exist_ok=True)
        with (directory / ".start.lock").open("ab") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            marker_path = directory / "start-intent.json"
            receipt_path = directory / "process-receipt.json"
            marker = {
                "experiment_id": identity,
                "intent_id": intent,
                "config_sha256": claims["config_sha256"],
                "split_sha256": claims["split_sha256"],
                "resolved_device": device,
            }
            if marker_path.exists():
                if json.loads(marker_path.read_text()) != marker:
                    raise DomainError("conflict", "Experiment ID already belongs to another run")
                if receipt_path.exists():
                    return json.loads(receipt_path.read_text())
                raise DomainError(
                    "needs_reconciliation", "A start was issued but no process receipt is available"
                )
            if claims["provider_commit"] != self.gateway.identity():
                raise DomainError(
                    "integration_precondition_failed", "Provider revision has changed"
                )
            versions = sorted(
                f"{item['scope']}:{item['type']}:{item['source_hash']}"
                for item in current_components
                if item.get("source_hash")
            )
            if versions != claims["component_versions"]:
                raise DomainError(
                    "integration_precondition_failed", "Provider components have changed"
                )
            derived = deepcopy(config)
            derived["mate"]["device"] = device
            factory = battery_factory(derived)
            if (
                factory is not None
                and str(factory.get("type", "")).casefold() == CUSTOM_BATTERY_FACTORY
            ):
                factory.setdefault("params", {})["split_file"] = str(
                    (directory / "split.json").resolve()
                )
            execution_check = self.gateway.validate_structure(derived)
            if not execution_check.get("valid"):
                raise DomainError(
                    "integration_precondition_failed",
                    "Resolved execution input is no longer valid",
                )
            resources = self._resources(binding, identity)
            publish_file(marker_path, json.dumps(marker, sort_keys=True).encode())
            snapshot = {
                "native_config": derived,
                "resources": resources,
                "provider_commit": claims["provider_commit"],
                "components": current_components,
                "requested_device": requested,
            }
            materialized = self.materializer.materialize(identity, intent, snapshot)
            prepared = self.gateway.prepare(materialized)
            self.materializer.record_receipt(identity, "prepare", prepared)
            process = self.gateway.spawn(prepared)
            self.materializer.record_receipt(identity, "process", process)
            return process

    def _receipt(self, experiment_id: str) -> dict[str, Any]:
        path = (
            experiment_directory(self.experiment_root, experiment_id)
            / "inputs"
            / "process-receipt.json"
        )
        legacy = False
        if not path.is_file():
            # Existing executions keep their original receipt location; new executions use the
            # experiment-scoped directory above.
            path = self.settings.data_dir / "inputs" / experiment_id / "process-receipt.json"
            legacy = True
        if not path.is_file():
            raise DomainError("needs_reconciliation", "No process receipt is available")
        value = json.loads(path.read_text())
        if value.get("experiment_id") != experiment_id:
            raise DomainError("needs_reconciliation", "Process receipt identity differs")
        if legacy and isinstance(value.get("directory_ref"), str):
            old_directory = self.settings.data_dir / value["directory_ref"]
            value["directory_ref"] = storage_key(self.storage_root, old_directory)
        return value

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

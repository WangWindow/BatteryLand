"""Provider validation and once-only process control in an isolated interpreter."""

import fcntl
import hashlib
import json
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from batteryland.common.atomic import publish_file
from batteryland.common.errors import DomainError
from batteryland.common.storage import experiment_directory
from batteryland.config import Settings
from batteryland.datasets.descriptor import DatasetDescriptors
from batteryland.datasets.federated.service import FederatedSplitService
from batteryland.datasets.splits.service import SplitService
from batteryland.db.contracts import UnitOfWorkFactory
from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.experiments.components.service import ComponentService
from batteryland.experiments.receipt import issue_receipt, verify_receipt
from batteryland.experiments.results.storage import LocalResultFiles
from batteryland.experiments.training import federated as federated_rules
from batteryland.experiments.training.materializer import ExecutionMaterializer
from batteryland.experiments.training.receipts import (
    ExecutionReceiptReconciler,
    ReceiptReconciliation,
)
from batteryland.experiments.training.resources import BatteryFileResolver
from batteryland.experiments.training.workspaces import (
    workspace_fingerprint,
    workspaces_root,
)
from batteryland.experiments.validated import parse_config_text, parse_inputs
from batteryland.provider.interface import TrainingProvider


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
        self.experiment_root = (experiment_root or self.storage_root / "experiments").resolve()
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
        ordinary = split_id is not None or split_version is not None
        federated = federated_split_id is not None
        if ordinary == federated or (ordinary and (split_id is None or split_version is None)):
            raise DomainError("invalid_input", "Bind exactly one ordinary or federated split")
        details: list[dict[str, Any]] = []
        if federated:
            assert federated_split_id is not None
            config = parse_config_text(config_text)
            binding: dict[str, Any] | None
            try:
                binding = self._federated_binding(federated_split_id)
            except DomainError as error:
                binding = None
                details.append(
                    {
                        "code": (
                            "federated_split_missing"
                            if error.symbol == "not_found"
                            else "federated_split_unusable"
                        ),
                        "message": error.message,
                    }
                )
            split = binding["payload"] if binding is not None else {}
            split_text = json.dumps(split, ensure_ascii=False)
            split_ref = {"federated_id": federated_split_id}
        else:
            assert split_id is not None and split_version is not None
            binding = self.splits.execution_binding(split_id, split_version)
            split_text = json.dumps(binding["provider_split"], ensure_ascii=False)
            config, split = parse_inputs(config_text, split_text)
            split_ref = {"id": split_id, "version": split_version}
        config = self.gateway.normalize_config(config)
        task = self.gateway.task_for(config)
        support = (
            self.gateway.federated_support() if federated or task.kind == "federated" else None
        )
        federated_supported = True
        if federated:
            if support is None:
                details.append(
                    {
                        "code": federated_rules.UNSUPPORTED,
                        "message": "This provider has no federated training runner",
                    }
                )
                federated_supported = False
            if task.kind != "federated":
                details.append(
                    {
                        "code": "federated_split_requires_federated_task",
                        "message": "A federated split requires the federated training task",
                    }
                )
                federated_supported = False
            elif support is not None:
                checked = federated_rules.validate(config, support)
                details.extend(detail.as_detail() for detail in checked.limitations)
                federated_supported = federated_supported and checked.supported
        elif task.kind == "federated":
            details.append(
                {
                    "code": "federated_task_requires_federated_split",
                    "message": "Federated training requires a federated split reference",
                }
            )
            federated_supported = False
        component_details = (
            self.components.limitation_details(config) if self.components is not None else []
        )
        commit = self.gateway.identity()
        if federated and (task.kind != "federated" or support is None):
            # The provider cannot resolve this task type, so there is no
            # meaningful structure check; the limitations explain why.
            provider = {"valid": True, "components": self.gateway.components()}
        else:
            try:
                provider = self.gateway.validate_structure(self.gateway.structure_config(config))
            except DomainError as error:
                if not component_details or error.symbol != "invalid_input":
                    raise
                # A deleted uploaded component is no longer installed, so provider
                # structure validation fails before the lifecycle limitation is reported.
                provider = {"valid": True, "components": self.gateway.components()}
        if not provider.get("valid"):
            raise DomainError("invalid_input", "Provider rejected the configuration")
        components = provider.get("components")
        if not isinstance(components, list):
            components = []
        versions = [
            f"{item['scope']}:{item['type']}:{item['source_hash']}"
            for item in components
            if isinstance(item, dict) and item.get("source_hash")
        ]
        supported = federated_supported
        limitations: list[str] = []
        if binding is not None:
            decision = self.gateway.evaluate(
                config, binding["provider_split"] if federated else split
            )
            supported = supported and decision.supported
            limitations.extend(decision.limitations)
            try:
                self._resources(binding)
            except DomainError as error:
                supported = False
                if federated:
                    details.append(
                        {
                            "code": "federated_split_unusable",
                            "message": error.message,
                        }
                    )
                else:
                    code = (
                        "ambiguous_member_file_names"
                        if "disambiguate identical file names" in error.message
                        else "source_files_missing_or_unreadable"
                    )
                    limitations.append(code)
        else:
            supported = False
        checkpoint_supported, checkpoint_ref, checkpoint_detail, checkpoint_codes = (
            self._checkpoint_validation(task, config, checkpoint_id)
        )
        supported = supported and checkpoint_supported
        limitations.extend(checkpoint_codes)
        limitations.extend(detail["code"] for detail in details)
        if component_details:
            limitations.extend(detail["code"] for detail in component_details)
            supported = False
        if not self.settings.validation_secret:
            raise DomainError("provider_unavailable", "Validation signing is not configured")
        receipt = issue_receipt(
            config_text,
            split_text,
            commit,
            versions,
            self.settings.validation_secret,
            execution_supported=supported,
            split_ref=split_ref,
            checkpoint_ref=checkpoint_ref,
        )
        return {
            "valid": True,
            "config": config,
            "split": split,
            "split_text": split_text,
            "split_id": split_id,
            "split_version": split_version,
            "federated_split_id": federated_split_id,
            "receipt": receipt,
            "execution_supported": supported,
            "limitations": limitations,
            "limitation_details": details + component_details,
            "checkpoint": checkpoint_detail,
        }

    def _federated_binding(self, federated_split_id: str) -> dict[str, Any]:
        if self.federated_splits is None:
            raise DomainError("unsupported_capability", "Federated split binding is not configured")
        return self.federated_splits.execution_binding(federated_split_id)

    def _checkpoint_validation(
        self,
        task: Any,
        config: dict[str, Any],
        checkpoint_id: str | None,
    ) -> tuple[bool, dict[str, Any] | None, dict[str, Any] | None, list[str]]:
        """Check an optional federated initial model or a required task checkpoint."""
        required = task.requires_checkpoint
        optional = task.kind == "federated" and checkpoint_id is not None
        if not required and not optional:
            return True, None, None, []
        if checkpoint_id is None:
            return False, None, None, ["checkpoint_required"]
        if self.checkpoints is None:
            return False, None, None, ["checkpoint_missing"]
        limitations: list[str] = []
        detail: dict[str, Any] = {
            "id": checkpoint_id,
            "matches": False,
            "differences": [],
            "missing_scalers": [],
        }
        reference = self.checkpoints.receipt_ref(checkpoint_id, strict=False)
        try:
            bundle = self.checkpoints.get(checkpoint_id)
        except DomainError:
            bundle = None
        if bundle is None:
            return False, reference, detail, ["checkpoint_missing"]
        weights = next((item for item in bundle["files"] if item["role"] == "weights"), None)
        missing_scalers = (
            self.checkpoints.missing_scalers(checkpoint_id) if task.evaluation_only else []
        )
        if missing_scalers:
            limitations.append("checkpoint_missing_scalers")
        if weights is None:
            limitations.append("checkpoint_missing")
            return False, reference, detail, limitations
        try:
            outcome = self.gateway.check_checkpoint(
                config, self.checkpoints.weights_path(checkpoint_id)
            )
        except DomainError as error:
            if error.symbol == "provider_unavailable":
                raise
            outcome = {
                "matches": False,
                "differences": [{"name": "", "reason": error.message}],
            }
        matches = bool(outcome.get("matches"))
        if not matches:
            limitations.append("checkpoint_model_mismatch")
        detail = {
            "id": checkpoint_id,
            "matches": matches,
            "differences": outcome.get("differences") or [],
            "missing_scalers": missing_scalers,
        }
        return matches and not missing_scalers, reference, detail, limitations

    def _resources(
        self,
        binding: dict[str, Any],
        experiment_id: str | None = None,
        config: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        resolved = self.file_resolver.resolve_members(binding["members"])
        metadata = {}
        for alias in resolved["source_roots"]:
            descriptor = self.descriptors.for_root(alias) if self.descriptors is not None else None
            metadata[alias] = {
                "labels": (
                    str(descriptor.labels_dir)
                    if descriptor is not None and descriptor.labels_dir is not None
                    else None
                ),
                "seen_unseen": (
                    str(descriptor.seen_unseen_dir)
                    if descriptor is not None and descriptor.seen_unseen_dir is not None
                    else None
                ),
            }
        data_pool: Path | None = None
        workspace: Path | None = None
        workspace_root: Path | None = None
        fingerprint: str | None = None
        factory = config.get("datafactory") if isinstance(config, dict) else None
        factory_type = factory.get("type") if isinstance(factory, dict) else None
        shared = (
            experiment_id is not None
            and isinstance(factory_type, str)
            and factory_type.casefold() in self.gateway.managed_split_factories()
        )
        if experiment_id is not None and not shared:
            # Provider-owned (or unmanaged) factories keep the experiment pool.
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
        if shared:
            split_identity = {
                "ref": binding.get("ref"),
                "split_id": binding.get("split_id"),
                "split_version": binding.get("split_version"),
                "split_document_id": binding.get("split_document_id"),
                "federated_split_id": binding.get("federated_split_id"),
                "provider_split_sha256": hashlib.sha256(
                    json.dumps(
                        binding["provider_split"],
                        ensure_ascii=False,
                        sort_keys=True,
                        separators=(",", ":"),
                    ).encode()
                ).hexdigest(),
            }
            roots = {
                alias: self.settings.source_roots[alias]
                for alias in resolved["source_roots"]
                if alias in self.settings.source_roots
            }
            fingerprint = workspace_fingerprint(
                roots=roots,
                metadata=metadata,
                split_identity=split_identity,
                provider_revision=self.gateway.identity(),
            )
            workspace_root = workspaces_root(self.storage_root)
            workspace = workspace_root / fingerprint
        return {
            "kind": "train",
            "splits": {
                "split": {
                    "ref": binding.get("ref")
                    or {
                        "id": binding["split_id"],
                        "version": binding["split_version"],
                    },
                    "provider_split": binding["provider_split"],
                    "sources": binding["sources"],
                    **resolved,
                    "metadata": metadata,
                    "data_pool": str(data_pool) if data_pool is not None else None,
                    "workspace_fingerprint": fingerprint,
                    "workspace_root": str(workspace_root) if workspace_root else None,
                    "workspace": str(workspace) if workspace else None,
                }
            },
        }

    def start(self, body: StartCommand) -> dict[str, Any]:
        ordinary = body.split_id is not None or body.split_version is not None
        federated = body.federated_split_id is not None
        if ordinary == federated or (
            ordinary and (body.split_id is None or body.split_version is None)
        ):
            raise DomainError("invalid_input", "Bind exactly one ordinary or federated split")
        if federated:
            assert body.federated_split_id is not None
            config = parse_config_text(body.config_text)
            binding = self._federated_binding(body.federated_split_id)
            split = binding["payload"]
            split_ref = {"federated_id": body.federated_split_id}
            expected_split_text = json.dumps(split, ensure_ascii=False)
        else:
            assert body.split_id is not None and body.split_version is not None
            config, split = parse_inputs(body.config_text, body.split_text)
            binding = self.splits.execution_binding(body.split_id, body.split_version)
            split_ref = {"id": body.split_id, "version": body.split_version}
            expected_split_text = json.dumps(binding["provider_split"], ensure_ascii=False)
        config = self.gateway.normalize_config(config)
        if self.components is not None:
            blocked = self.components.blocked(config)
            if blocked is not None:
                raise DomainError(
                    "unsupported_capability",
                    blocked["message"],
                    details={
                        "code": blocked["code"],
                        "scope": blocked["scope"],
                        "type": blocked["type"],
                    },
                )
        checkpoint_ref: dict[str, Any] | None = None
        task = self.gateway.task_for(config)
        if task.requires_checkpoint or (task.kind == "federated" and body.checkpoint_id):
            if body.checkpoint_id is None or self.checkpoints is None:
                raise DomainError("unsupported_capability", "This task requires a bound checkpoint")
            try:
                checkpoint_ref = self.checkpoints.receipt_ref(body.checkpoint_id, strict=True)
            except DomainError:
                raise DomainError(
                    "conflict", "The bound checkpoint is missing; validate and bind it again"
                ) from None
        claims = verify_receipt(
            body.receipt,
            body.config_text,
            body.split_text,
            self.settings.validation_secret,
            max_age_seconds=None,
            split_ref=split_ref,
            checkpoint_ref=checkpoint_ref,
        )
        if expected_split_text != body.split_text:
            raise DomainError(
                "invalid_input", "Validated split no longer matches its saved version"
            )
        if federated and task.kind != "federated":
            raise DomainError(
                "unsupported_capability", "Federated splits require the federated task"
            )
        current_components = self.gateway.components()
        decision = self.gateway.evaluate(config, binding["provider_split"] if federated else split)
        supported = decision.supported
        if not claims["execution_supported"] or not supported:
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
                    return self._receipt(identity)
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
            # Drafts saved before the BatteryLand adapter was retired carry its
            # component version in their signed receipt; the execution config is
            # already rewritten to the provider factory.
            expected_versions = self.gateway.normalize_claimed_versions(
                claims["component_versions"], current_components
            )
            if versions != expected_versions:
                raise DomainError(
                    "integration_precondition_failed", "Provider components have changed"
                )
            derived = deepcopy(config)
            derived["mate"]["device"] = device
            derived = self.gateway.bind_managed_split(derived, directory / "split.json")
            checkpoint_info: dict[str, Any] | None = None
            if task.requires_checkpoint or (task.kind == "federated" and body.checkpoint_id):
                if body.checkpoint_id is None or self.checkpoints is None:
                    raise DomainError(
                        "unsupported_capability", "This task requires a bound checkpoint"
                    )
                pretrain = directory / "pretrain"
                if pretrain.is_symlink():
                    raise DomainError(
                        "integration_precondition_failed", "Checkpoint directory is unsafe"
                    )
                checkpoint_info = self.checkpoints.materialize(body.checkpoint_id, pretrain)
                if task.requires_checkpoint:
                    derived["mate"]["pretrain_path"] = str(pretrain.resolve())
            execution_check = self.gateway.validate_structure(derived)
            if not execution_check.get("valid"):
                raise DomainError(
                    "integration_precondition_failed",
                    "Resolved execution input is no longer valid",
                )
            resources = self._resources(binding, identity, config)
            if federated:
                resources["federated"] = {
                    "federated_split_id": binding["federated_split_id"],
                    "payload": binding["payload"],
                    "clients": binding["clients"],
                }
            if checkpoint_info is not None:
                resources = resources | {"checkpoint": checkpoint_info}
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
            path = (
                experiment_directory(self.experiment_root, experiment_id)
                / "inputs"
                / f"{stage}-receipt.json"
            )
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

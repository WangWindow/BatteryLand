"""Validation and execution-binding checks for training experiments."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import TYPE_CHECKING, Any

from batteryland.common.errors import DomainError
from batteryland.experiments.document import (
    check_envelope,
    parse_document,
    requires_external_checkpoint,
)
from batteryland.experiments.receipt import issue_receipt
from batteryland.experiments.training import federated as federated_rules
from batteryland.experiments.training.workspaces import workspace_fingerprint
from batteryland.experiments.validated import parse_split_text

if TYPE_CHECKING:
    from batteryland.experiments.training.runs import TrainingRunService


def validate(
    service: TrainingRunService,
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
    config, envelope = parse_document(config_text)
    check_envelope(
        envelope,
        name=None,
        split_id=split_id,
        split_version=split_version,
        federated_split_id=federated_split_id,
        checkpoint_id=checkpoint_id,
    )
    details: list[dict[str, Any]] = []
    if federated:
        assert federated_split_id is not None
        binding: dict[str, Any] | None
        try:
            binding = service._federated_binding(federated_split_id)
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
        binding = service.splits.execution_binding(split_id, split_version)
        split_text = json.dumps(binding["provider_split"], ensure_ascii=False)
        split = parse_split_text(split_text)
        split_ref = {"id": split_id, "version": split_version}
    config = service.gateway.normalize_config(config)
    task = service.gateway.task_for(config)
    if (
        envelope is not None
        and checkpoint_id is not None
        and not requires_external_checkpoint(task)
    ):
        raise DomainError("invalid_input", "Checkpoint binding is not supported for this task")
    support = service.gateway.federated_support() if federated or task.kind == "federated" else None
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
        service.components.limitation_details(config) if service.components is not None else []
    )
    commit = service.gateway.identity()
    if federated and (task.kind != "federated" or support is None):
        # The provider cannot resolve this task type, so there is no
        # meaningful structure check; the limitations explain why.
        provider = {"valid": True, "components": service.gateway.components()}
    else:
        try:
            provider = service.gateway.validate_structure(service.gateway.structure_config(config))
        except DomainError as error:
            if not component_details or error.symbol != "invalid_input":
                raise
            # A deleted uploaded component is no longer installed, so provider
            # structure validation fails before the lifecycle limitation is reported.
            provider = {"valid": True, "components": service.gateway.components()}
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
        decision = service.gateway.evaluate(
            config, binding["provider_split"] if federated else split
        )
        supported = supported and decision.supported
        limitations.extend(decision.limitations)
        try:
            service._resources(binding)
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
        service._checkpoint_validation(task, config, checkpoint_id)
    )
    supported = supported and checkpoint_supported
    limitations.extend(checkpoint_codes)
    limitations.extend(detail["code"] for detail in details)
    if component_details:
        limitations.extend(detail["code"] for detail in component_details)
        supported = False
    if not service.settings.validation_secret:
        raise DomainError("provider_unavailable", "Validation signing is not configured")
    receipt = issue_receipt(
        config_text,
        split_text,
        commit,
        versions,
        service.settings.validation_secret,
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


def federated_binding(service: TrainingRunService, federated_split_id: str) -> dict[str, Any]:
    if service.federated_splits is None:
        raise DomainError("unsupported_capability", "Federated split binding is not configured")
    return service.federated_splits.execution_binding(federated_split_id)


def checkpoint_validation(
    service: TrainingRunService,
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
    if service.checkpoints is None:
        return False, None, None, ["checkpoint_missing"]
    limitations: list[str] = []
    detail: dict[str, Any] = {
        "id": checkpoint_id,
        "matches": False,
        "differences": [],
        "missing_scalers": [],
    }
    reference = service.checkpoints.receipt_ref(checkpoint_id, strict=False)
    try:
        bundle = service.checkpoints.get(checkpoint_id)
    except DomainError:
        bundle = None
    if bundle is None:
        return False, reference, detail, ["checkpoint_missing"]
    weights = next((item for item in bundle["files"] if item["role"] == "weights"), None)
    missing_scalers = (
        service.checkpoints.missing_scalers(checkpoint_id) if task.evaluation_only else []
    )
    if missing_scalers:
        limitations.append("checkpoint_missing_scalers")
    if weights is None:
        limitations.append("checkpoint_missing")
        return False, reference, detail, limitations
    try:
        outcome = service.gateway.check_checkpoint(
            config, service.checkpoints.weights_path(checkpoint_id)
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


def resolve_resources(
    service: TrainingRunService,
    binding: dict[str, Any],
    experiment_id: str | None = None,
    config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    resolved = service.file_resolver.resolve_members(binding["members"])
    metadata = {}
    for alias in resolved["source_roots"]:
        descriptor = (
            service.descriptors.for_root(alias) if service.descriptors is not None else None
        )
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
        and factory_type.casefold() in service.gateway.managed_split_factories()
    )
    if experiment_id is not None and not shared:
        # Provider-owned (or unmanaged) factories keep the experiment pool.
        data_pool = service.roots.data_pool(experiment_id)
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
            alias: service.settings.source_roots[alias]
            for alias in resolved["source_roots"]
            if alias in service.settings.source_roots
        }
        fingerprint = workspace_fingerprint(
            roots=roots,
            metadata=metadata,
            split_identity=split_identity,
            provider_revision=service.gateway.identity(),
        )
        workspace_root = service.roots.workspaces
        workspace = service.roots.workspace(fingerprint)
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

"""Start a validated training run exactly once in an isolated interpreter."""

from __future__ import annotations

import fcntl
import json
from copy import deepcopy
from typing import TYPE_CHECKING, Any

from batteryland.common.atomic import publish_file
from batteryland.common.errors import DomainError
from batteryland.datasets.federated import declaration
from batteryland.experiments.document.bindings import (
    SplitReference,
    ensure_checkpoint_supported,
    federated_binding,
    parse_split_text,
)
from batteryland.experiments.document.receipt import verify_receipt
from batteryland.experiments.document.yaml import check_envelope, parse_document

if TYPE_CHECKING:
    from batteryland.experiments.training.runs import StartCommand, TrainingRunService


def start(service: TrainingRunService, body: StartCommand) -> dict[str, Any]:
    reference = SplitReference(body.split_id, body.split_version, body.federated_split_id)
    federated = reference.federated
    if federated:
        assert body.federated_split_id is not None
        binding = federated_binding(service.federated_splits, body.federated_split_id)
        split = binding["payload"]
        expected_split_text = json.dumps(split, ensure_ascii=False)
    else:
        assert body.split_id is not None and body.split_version is not None
        split = parse_split_text(body.split_text)
        binding = service.splits.execution_binding(body.split_id, body.split_version)
        expected_split_text = json.dumps(binding["provider_split"], ensure_ascii=False)
    config, envelope = parse_document(body.config_text)
    config = service.gateway.normalize_config(config)
    task = service.gateway.task_for(config)
    # A stored row reaches start through federated_split_id for both forms. For a
    # computed partition that id is only the row's own identity: the envelope
    # names the base split and the settings, so it must not be read as a legacy
    # reference to the row.
    computed = federated and envelope is not None and "federated" in envelope
    check_envelope(
        envelope,
        name=None,
        split_id=reference.split_id,
        split_version=reference.split_version,
        federated_split_id=None if computed else reference.federated_split_id,
        checkpoint_id=body.checkpoint_id,
        task_kind=task.kind,
        federated_base_split=binding.get("base_split") if federated else None,
    )
    expected_ref = reference.receipt_ref
    if _receipt_has_federated_ref(body.receipt):
        if not computed:
            raise DomainError("invalid_input", "Validation receipt does not match the input")
        expected_ref = _federated_receipt_ref(binding, envelope["federated"])
    elif computed:
        # The legacy receipt names only the row.  Still prove the row's stored
        # identity is exactly the one the envelope declares before trusting it.
        _federated_receipt_ref(binding, envelope["federated"])
    if service.components is not None:
        blocked = service.components.blocked(config)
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
    ensure_checkpoint_supported(envelope, body.checkpoint_id, task)
    if task.requires_checkpoint or (task.kind == "federated" and body.checkpoint_id):
        if body.checkpoint_id is None or service.checkpoints is None:
            raise DomainError("unsupported_capability", "This task requires a bound checkpoint")
        try:
            checkpoint_ref = service.checkpoints.receipt_ref(body.checkpoint_id, strict=True)
        except DomainError:
            raise DomainError(
                "conflict", "The bound checkpoint is missing; validate and bind it again"
            ) from None
    claims = verify_receipt(
        body.receipt,
        body.config_text,
        body.split_text,
        service.settings.validation_secret,
        max_age_seconds=None,
        split_ref=expected_ref,
        checkpoint_ref=checkpoint_ref,
    )
    if expected_split_text != body.split_text:
        raise DomainError("invalid_input", "Validated split no longer matches its saved version")
    if federated and task.kind != "federated":
        raise DomainError("unsupported_capability", "Federated splits require the federated task")
    current_components = service.gateway.components()
    decision = service.gateway.evaluate(config, binding["provider_split"] if federated else split)
    supported = decision.supported
    if not claims["execution_supported"] or not supported:
        raise DomainError("unsupported_capability", "Training components cannot execute this split")
    requested = config["mate"]["device"]
    device = body.resolved_device
    if not device.startswith("cuda:") or not device[5:].isdigit():
        raise DomainError("unsupported_device", "Resolved device must be cuda:N")
    if requested != "auto" and requested != device:
        raise DomainError("unsupported_device", "Explicit CUDA device cannot be remapped")
    identity = str(body.experiment_id)
    intent = str(body.intent_id)
    directory = service.roots.inputs(identity)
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
                return service._receipt(identity)
            raise DomainError(
                "needs_reconciliation", "A start was issued but no process receipt is available"
            )
        if claims["provider_commit"] != service.gateway.identity():
            raise DomainError("integration_precondition_failed", "Provider revision has changed")
        versions = sorted(
            f"{item['scope']}:{item['type']}:{item['source_hash']}"
            for item in current_components
            if item.get("source_hash")
        )
        # Drafts saved before the BatteryLand adapter was retired carry its
        # component version in their signed receipt; the execution config is
        # already rewritten to the provider factory.
        expected_versions = service.gateway.normalize_claimed_versions(
            claims["component_versions"], current_components
        )
        if versions != expected_versions:
            raise DomainError("integration_precondition_failed", "Provider components have changed")
        derived = deepcopy(config)
        derived["mate"]["device"] = device
        derived = service.gateway.bind_managed_split(derived, directory / "split.json")
        checkpoint_info: dict[str, Any] | None = None
        if task.requires_checkpoint or (task.kind == "federated" and body.checkpoint_id):
            if body.checkpoint_id is None or service.checkpoints is None:
                raise DomainError("unsupported_capability", "This task requires a bound checkpoint")
            pretrain = service.roots.pretrain(identity)
            if pretrain.is_symlink():
                raise DomainError(
                    "integration_precondition_failed", "Checkpoint directory is unsafe"
                )
            checkpoint_info = service.checkpoints.materialize(body.checkpoint_id, pretrain)
            if task.requires_checkpoint:
                derived["mate"]["pretrain_path"] = str(pretrain.resolve())
        execution_check = service.gateway.validate_structure(derived)
        if not execution_check.get("valid"):
            raise DomainError(
                "integration_precondition_failed",
                "Resolved execution input is no longer valid",
            )
        resources = service._resources(binding, identity, config)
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
        materialized = service.materializer.materialize(identity, intent, snapshot)
        prepared = service.gateway.prepare(materialized)
        service.materializer.record_receipt(identity, "prepare", prepared)
        process = service.gateway.spawn(prepared)
        service.materializer.record_receipt(identity, "process", process)
        return process


def _receipt_has_federated_ref(receipt: dict[str, Any]) -> bool:
    split_ref = receipt.get("split_ref") if isinstance(receipt, dict) else None
    return isinstance(split_ref, dict) and set(split_ref) == {"federated"}


def _federated_receipt_ref(binding: dict[str, Any], settings: dict[str, Any]) -> dict[str, Any]:
    """Recompute the identity the receipt must bind for this stored row."""
    base = binding.get("base_split")
    if not isinstance(base, dict) or not base.get("id") or base.get("version") is None:
        raise DomainError("invalid_input", "The federated split is missing its base split identity")
    expected = declaration.receipt_ref(base, settings, binding["payload"])
    if binding.get("content_hash") != expected["federated"]["content_hash"]:
        raise DomainError(
            "invalid_input",
            "The stored federated split does not match the experiment document",
        )
    return expected

"""Validated input workflow owned by the data service."""

from __future__ import annotations

import json
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from uuid import uuid4

from batteryland.audit.record import OperationLogEntry, record_operation
from batteryland.common.errors import DomainError
from batteryland.common.time import utc_now
from batteryland.datasets.federated.service import FederatedSplitService
from batteryland.datasets.splits.service import SplitService
from batteryland.db.contracts import Record, UnitOfWork, UnitOfWorkFactory
from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.experiments.components.references import component_references
from batteryland.experiments.components.repository import state_name
from batteryland.experiments.document.bindings import (
    SplitReference,
    ensure_checkpoint_supported,
    federated_binding,
    parse_split_text,
)
from batteryland.experiments.document.receipt import verify_receipt
from batteryland.experiments.document.yaml import check_envelope, parse_document
from batteryland.experiments.records.states import ACTIVE_STATES
from batteryland.providers.interface import TrainingProvider


@dataclass(frozen=True)
class _Validated:
    claims: Record
    config: Record
    split: Record
    binding: Record
    split_id: str | None
    split_version: int | None
    federated_split_id: str | None
    prepared: Record | None


class ValidatedExperimentService:
    def __init__(
        self,
        units: UnitOfWorkFactory,
        secret: str,
        splits: SplitService,
        checkpoints: CheckpointService | None = None,
        *,
        provider: TrainingProvider,
        federated_splits: FederatedSplitService | None = None,
    ) -> None:
        self.units = units
        self.secret = secret
        self.splits = splits
        self.checkpoints = checkpoints
        self.provider = provider
        self.federated_splits = federated_splits

    def create(
        self,
        name: str,
        config_text: str,
        split_text: str,
        split_id: str | None,
        split_version: int | None,
        receipt: Record,
        checkpoint_id: str | None = None,
        federated_split_id: str | None = None,
    ) -> Record:
        validated = self._validated(
            name,
            config_text,
            split_text,
            split_id,
            split_version,
            receipt,
            checkpoint_id,
            federated_split_id,
        )
        identity = str(uuid4())
        with self.units() as unit:
            bound_federated_id = validated.federated_split_id
            if validated.prepared is not None:
                bound_federated_id = self._bind_federated(unit, validated.prepared)
            document = unit.documents.publish(
                "experiment_draft",
                identity,
                1,
                {"native_config": validated.config, "bindings": {}},
            )
            unit.experiments.add(
                identity,
                {"name": name, "kind": "train"},
                document.id,
                self._references(validated.binding.get("split_document_id"), bound_federated_id),
                self._query(validated.config, validated.split_id),
            )
            unit.validated_inputs.add(
                identity,
                1,
                self._input_value(
                    config_text,
                    split_text,
                    validated.split_id,
                    validated.split_version,
                    bound_federated_id,
                    validated.config,
                    validated.split,
                    receipt,
                    validated.claims,
                    checkpoint_id,
                ),
            )
            record_operation(
                unit,
                OperationLogEntry(
                    category="experiment",
                    action="创建实验",
                    target_kind="experiment",
                    target_id=identity,
                    target_name=name,
                    summary=f"创建实验「{name}」",
                    detail={
                        "revision": 1,
                        "device": validated.config["mate"]["device"],
                        "split_id": validated.split_id,
                        "federated_split_id": bound_federated_id,
                    },
                ),
            )
        return self.get(identity)

    @staticmethod
    def _query(config: Record, split_id: str | None) -> Record:
        return {
            "source_id": None,
            "split_id": split_id,
            "model_type": config.get("model", {}).get("type")
            if isinstance(config.get("model"), dict)
            else None,
            "task_type": config.get("task", {}).get("type")
            if isinstance(config.get("task"), dict)
            else None,
            "requested_device": config["mate"]["device"],
            "source_domain": None,
            "target_domain": None,
        }

    @staticmethod
    def _references(split_document_id: str | None, federated_split_id: str | None) -> Record:
        return {
            "split_document_id": split_document_id,
            "federated_split_id": federated_split_id,
            "source_split_document_id": None,
            "target_split_document_id": None,
            "checkpoint_id": None,
        }

    def _validated(
        self,
        name: str,
        config_text: str,
        split_text: str,
        split_id: str | None,
        split_version: int | None,
        receipt: Record,
        checkpoint_id: str | None,
        federated_split_id: str | None = None,
    ) -> _Validated:
        reference = SplitReference(split_id, split_version, federated_split_id)
        config, envelope = parse_document(config_text)
        config = self.provider.normalize_config(config)
        task = self.provider.task_for(config)
        check_envelope(
            envelope,
            name=name,
            split_id=split_id,
            split_version=split_version,
            federated_split_id=federated_split_id,
            checkpoint_id=checkpoint_id,
            task_kind=task.kind,
        )
        computed = (
            not reference.federated
            and task.kind == "federated"
            and envelope is not None
            and "federated" in envelope
        )
        expected_ref = None
        if checkpoint_id is not None:
            ensure_checkpoint_supported(envelope, checkpoint_id, task)
            if self.checkpoints is None:
                raise DomainError("unsupported_capability", "Checkpoint binding is not configured")
            expected_ref = self.checkpoints.receipt_ref(checkpoint_id, strict=False)
        stored_split_id = split_id
        stored_split_version = split_version
        stored_federated_id = federated_split_id
        prepared: Record | None = None
        if reference.federated:
            assert federated_split_id is not None
            binding = federated_binding(self.federated_splits, federated_split_id)
            split = binding["payload"]
            expected_text = json.dumps(split, ensure_ascii=False)
            if split_text != expected_text:
                raise DomainError(
                    "invalid_input", "Experiment split differs from its saved version"
                )
            receipt_ref = reference.receipt_ref
        elif computed:
            assert split_id is not None and split_version is not None and envelope is not None
            if self.federated_splits is None:
                raise DomainError(
                    "unsupported_capability", "Federated partition generation is not configured"
                )
            base = self.splits.get(split_id, split_version)
            prepared = self.federated_splits.prepare(base, envelope["federated"])
            binding = prepared["binding"]
            split = prepared["payload"]
            expected_text = json.dumps(split, ensure_ascii=False)
            if split_text != expected_text:
                raise DomainError(
                    "invalid_input", "Experiment split differs from its saved version"
                )
            receipt_ref = binding["ref"]
            # The stored draft binds the generated row, never the base split and
            # the federated record together (SplitReference refuses that pair).
            stored_split_id = None
            stored_split_version = None
            stored_federated_id = None
        else:
            assert split_id is not None and split_version is not None
            binding = self.splits.execution_binding(split_id, split_version)
            split = parse_split_text(split_text)
            receipt_ref = reference.receipt_ref
        claims = verify_receipt(
            receipt,
            config_text,
            split_text,
            self.secret,
            split_ref=receipt_ref,
            checkpoint_ref=expected_ref,
        )
        if not reference.federated and not computed and split != binding["provider_split"]:
            raise DomainError("invalid_input", "Experiment split differs from its saved version")
        if claims["provider_commit"] != self.provider.revision():
            raise DomainError("integration_precondition_failed", "Provider revision has changed")
        return _Validated(
            claims=claims,
            config=config,
            split=split,
            binding=binding,
            split_id=stored_split_id,
            split_version=stored_split_version,
            federated_split_id=stored_federated_id,
            prepared=prepared,
        )

    @staticmethod
    def _bind_federated(unit: UnitOfWork, prepared: Record) -> str:
        """Return the auto-created row id for one computed partition.

        The row is written in the experiment's transaction so a failed save
        leaves no orphan.  ``find_or_add`` serializes concurrent creators on the
        unique content hash and returns the winner's row to the loser.
        """
        record, _ = unit.federated_splits.find_or_add(
            str(uuid4()),
            name=f"auto:{prepared['content_hash'][:16]}",
            dataset=prepared["dataset"],
            base_split_id=prepared["base_split_id"],
            base_split_version=prepared["base_split_version"],
            content_hash=prepared["content_hash"],
            payload=prepared["payload"],
            method=prepared["method"],
            seed=prepared["seed"],
            client_count=prepared["client_count"],
            ratio=prepared["ratio"],
            alpha=prepared["alpha"],
        )
        return record["id"]

    @staticmethod
    def _input_value(
        config_text: str,
        split_text: str,
        split_id: str | None,
        split_version: int | None,
        federated_split_id: str | None,
        config: Record,
        split: Record,
        receipt: Record,
        claims: Record,
        checkpoint_id: str | None,
    ) -> Record:
        return {
            "config_text": config_text,
            "split_text": split_text,
            "split_id": split_id,
            "split_version": split_version,
            "federated_split_id": federated_split_id,
            "config_sha256": claims["config_sha256"],
            "split_sha256": claims["split_sha256"],
            "config": config,
            "split": split,
            "receipt": receipt,
            "provider_commit": claims["provider_commit"],
            "checkpoint_bundle_id": checkpoint_id,
        }

    def update(
        self,
        identity: str,
        expected_revision: int,
        name: str,
        config_text: str,
        split_text: str,
        split_id: str | None,
        split_version: int | None,
        receipt: Record,
        checkpoint_id: str | None = None,
        federated_split_id: str | None = None,
    ) -> Record:
        validated = self._validated(
            name,
            config_text,
            split_text,
            split_id,
            split_version,
            receipt,
            checkpoint_id,
            federated_split_id,
        )
        with self.units() as unit:
            header = unit.experiments.get(identity)
            unit.validated_inputs.get(identity)
            if header["state"] != "draft" or header["revision"] != expected_revision:
                raise DomainError("conflict", "Validated draft changed or was submitted")
            bound_federated_id = validated.federated_split_id
            if validated.prepared is not None:
                bound_federated_id = self._bind_federated(unit, validated.prepared)
            document = unit.documents.publish(
                "experiment_draft",
                identity,
                expected_revision + 1,
                {"native_config": validated.config, "bindings": {}},
            )
            unit.experiments.update(
                identity,
                expected_revision,
                {"name": name, "kind": "train"},
                document.id,
                self._references(validated.binding.get("split_document_id"), bound_federated_id),
                self._query(validated.config, validated.split_id),
            )
            unit.validated_inputs.add(
                identity,
                expected_revision + 1,
                self._input_value(
                    config_text,
                    split_text,
                    validated.split_id,
                    validated.split_version,
                    bound_federated_id,
                    validated.config,
                    validated.split,
                    receipt,
                    validated.claims,
                    checkpoint_id,
                ),
            )
            record_operation(
                unit,
                OperationLogEntry(
                    category="experiment",
                    action="编辑实验",
                    target_kind="experiment",
                    target_id=identity,
                    target_name=name,
                    summary=f"编辑实验「{name}」",
                    detail={
                        "revision": expected_revision + 1,
                        "device": validated.config["mate"]["device"],
                        "split_id": validated.split_id,
                        "federated_split_id": bound_federated_id,
                    },
                ),
            )
        return self.get(identity)

    def get(self, identity: str, version: int | None = None) -> Record:
        with self.units() as unit:
            header = unit.experiments.get(identity)
            value = unit.validated_inputs.get(identity, version)
        return {
            "id": identity,
            "name": header["name"],
            "state": header["state"],
            "revision": header["revision"],
            "requested_device": header["requested_device"],
            "resolved_device": header["effective_device"],
            "actual_device": header["actual_device"],
            "actual_gpu_uuid": header["actual_gpu_uuid"],
            **value,
        }

    def delete(self, identity: str) -> Record:
        with self.units() as unit:
            header = unit.experiments.get(identity)
            unit.experiments.delete(identity)
            record_operation(
                unit,
                OperationLogEntry(
                    category="experiment",
                    action="删除实验",
                    target_kind="experiment",
                    target_id=identity,
                    target_name=header["name"],
                    summary=f"删除实验「{header['name']}」",
                    detail={"state": header["state"]},
                ),
            )
        return {"deleted": True}

    def status(self, identity: str) -> Record:
        with self.units() as unit:
            return unit.experiments.status(identity)

    def list(self, filters: Record, page: int, page_size: int) -> Record:
        filters = dict(filters)
        if filters.get("federated") is not None:
            filters["federated_task_types"] = self._federated_task_types()
        with self.units() as unit:
            result = unit.experiments.list_experiments(filters, page, page_size)
        return {**result, "items": [self._summary(item) for item in result["items"]]}

    def _federated_task_types(self) -> frozenset[str]:
        """Task names the configured provider declares with federated semantics."""
        names = set()
        try:
            schemas = self.provider.tasks()
        except DomainError:
            # Listing experiments must not depend on the training interpreter;
            # the provider capability below still declares the federated task.
            schemas = ()
        for schema in schemas:
            name = schema.get("type")
            if isinstance(name, str) and name.strip():
                if self.provider.task_descriptor(name).kind == "federated":
                    names.add(name.casefold())
        support = self.provider.federated_support()
        if support is not None and support.task_type.strip():
            # The runner registers the federated task in-process, so the task
            # catalog may not list it; the capability still declares its name.
            names.add(support.task_type.casefold())
        return frozenset(names)

    @staticmethod
    def _summary(value: Record) -> Record:
        return {
            key: item
            for key, item in value.items()
            if not key.startswith("_")
            and not key.endswith("_document_id")
            and key != "checkpoint_id"
        }

    def queue(self) -> Record:
        with self.units() as unit:
            waiting = unit.experiments.executions({"queued"})
            active = unit.experiments.executions(ACTIVE_STATES)
        paused = any(item["state"] == "needs_reconciliation" for item in active)
        return {
            "waiting": [self._summary(item) for item in waiting],
            "active": [self._summary(item) for item in active],
            "dispatch_paused": paused,
            "reason": "Execution identity requires reconciliation" if paused else None,
        }

    def executions(self, states: Collection[str]) -> Sequence[Record]:
        with self.units() as unit:
            return unit.experiments.executions(states)

    def members(
        self, identity: str, version: int | None, partition: str | None, page: int, page_size: int
    ) -> Record:
        with self.units() as unit:
            return unit.validated_inputs.members(identity, version, partition, page, page_size)

    @staticmethod
    def _refuse_unavailable_component(unit: UnitOfWork, config: Record) -> None:
        references = component_references(config)
        if not references:
            return
        states = unit.components.states_for(references)
        for scope, name in references:
            state = state_name(states.get((scope, name)))
            if state == "enabled":
                continue
            if state == "deleted":
                code = "component_deleted"
                message = (
                    f"Component {scope}:{name} was deleted; restore it or choose another component"
                )
            else:
                code = "component_disabled"
                message = f"Component {scope}:{name} is disabled; enable it before submitting"
            raise DomainError(
                "unsupported_capability",
                message,
                details={"code": code, "scope": scope, "type": name},
            )

    def submit(self, identity: str) -> Record:
        with self.units() as unit:
            header = unit.experiments.get(identity)
            value = unit.validated_inputs.get(identity)
            if header["state"] == "draft":
                if value["provider_commit"] != self.provider.revision():
                    raise DomainError(
                        "integration_precondition_failed",
                        "Provider revision has changed; validate and save the configuration again",
                    )
                self._refuse_unavailable_component(unit, value["config"])
                if not value["receipt"]["execution_supported"]:
                    raise DomainError(
                        "unsupported_capability",
                        "The provider cannot execute this task or dataset binding",
                    )
                task = self.provider.task_for(value["config"])
                if task.requires_checkpoint or value["receipt"].get("checkpoint_ref") is not None:
                    bundle_id = value.get("checkpoint_id")
                    if bundle_id is None or self.checkpoints is None:
                        raise DomainError(
                            "unsupported_capability", "This task needs a bound checkpoint"
                        )
                    try:
                        current = self.checkpoints.receipt_ref(bundle_id, strict=True)
                    except DomainError:
                        raise DomainError(
                            "conflict",
                            "The bound checkpoint is missing; validate and bind it again",
                        ) from None
                    if current != value["receipt"].get("checkpoint_ref"):
                        raise DomainError(
                            "conflict",
                            "The bound checkpoint changed after validation; validate again",
                        )
                    if task.evaluation_only:
                        missing = self.checkpoints.missing_scalers(bundle_id)
                        if missing:
                            raise DomainError(
                                "conflict",
                                "Evaluation needs both label scalers on the bound checkpoint",
                            )
                unit.experiments.enqueue(
                    identity,
                    header["revision"],
                    header["draft_document_id"],
                    value["config"]["mate"]["device"],
                    str(uuid4()),
                )
                record_operation(
                    unit,
                    OperationLogEntry(
                        category="experiment",
                        action="提交训练",
                        target_kind="experiment",
                        target_id=identity,
                        target_name=header["name"],
                        summary=f"提交训练「{header['name']}」",
                        detail={
                            "revision": header["revision"],
                            "device": value["config"]["mate"]["device"],
                        },
                    ),
                )
            elif header["state"] not in {
                "queued",
                "starting",
                "running",
                "stopping",
                "needs_reconciliation",
            }:
                raise DomainError("conflict", "A finished experiment cannot run again")
        return self.get(identity)

    def stop(self, identity: str) -> Record:
        with self.units() as unit:
            header = unit.experiments.get(identity)
            state = header["state"]
            requested_at = utc_now()
            target: str | None = None
            if state == "queued":
                target = "cancelled"
                changed = unit.experiments.transition(
                    identity, {state}, target, {"stop_requested_at": requested_at}
                )
            elif state in {"starting", "running"}:
                target = "stopping"
                changed = unit.experiments.transition(
                    identity, {state}, target, {"stop_requested_at": requested_at}
                )
            elif state == "stopping":
                changed = True
            elif state == "needs_reconciliation":
                raise DomainError(
                    "needs_reconciliation", "Verify the original process before stopping"
                )
            else:
                raise DomainError("conflict", "Only queued or active experiments can be stopped")
            if not changed:
                raise DomainError("conflict", "Experiment state changed while stopping")
            if target is not None:
                record_operation(
                    unit,
                    OperationLogEntry(
                        category="experiment",
                        action="停止训练",
                        target_kind="experiment",
                        target_id=identity,
                        target_name=header["name"],
                        summary=f"停止训练「{header['name']}」",
                        detail={"from": state, "to": target},
                    ),
                )
        return self.get(identity)

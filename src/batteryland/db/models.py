"""Relational identity, state, and rebuildable query projections."""

from typing import Any
from uuid import uuid4

from sqlalchemy import (
    JSON,
    Boolean,
    CheckConstraint,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    String,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from batteryland.common.time import utc_now


def new_id() -> str:
    return str(uuid4())


class Base(DeclarativeBase):
    pass


class Identity:
    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    created_at: Mapped[str] = mapped_column(
        default=utc_now, server_default=text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    )


class DataSourceRow(Identity, Base):
    __tablename__ = "data_sources"
    name: Mapped[str] = mapped_column(unique=True)
    root_alias: Mapped[str]
    group_prefix: Mapped[str] = mapped_column(default="", server_default="")
    revision: Mapped[int] = mapped_column(default=1, server_default="1")
    availability: Mapped[str] = mapped_column(default="unchecked", server_default="unchecked")


class BatteryRow(Identity, Base):
    __tablename__ = "batteries"
    __table_args__ = (
        UniqueConstraint("source_id", "file_name"),
        Index("ix_battery_source", "source_id"),
        Index("ix_battery_parent", "parent_battery_id"),
        Index("ix_battery_file_name", "file_name"),
        Index("ix_battery_created", "created_at", "id"),
    )
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"))
    file_name: Mapped[str]
    relative_key: Mapped[str] = mapped_column(default="", server_default="")
    parent_battery_id: Mapped[str | None] = mapped_column(ForeignKey("batteries.id"))
    attributes: Mapped[dict[str, Any]] = mapped_column(
        "metadata", JSON, default=dict, server_default="{}"
    )
    availability: Mapped[str] = mapped_column(default="unchecked", server_default="unchecked")
    file_size_bytes: Mapped[int | None]
    modified_at_ns: Mapped[int | None]


class CatalogScanRow(Base):
    __tablename__ = "catalog_scans"
    id: Mapped[str] = mapped_column(String(32), primary_key=True, default="assets")
    state: Mapped[str] = mapped_column(default="idle", server_default="idle")
    generation: Mapped[int] = mapped_column(default=0, server_default="0")
    file_count: Mapped[int] = mapped_column(default=0, server_default="0")
    source_count: Mapped[int] = mapped_column(default=0, server_default="0")
    started_at: Mapped[str | None]
    completed_at: Mapped[str | None]
    error: Mapped[str | None]


class LogicalDatasetRow(Identity, Base):
    __tablename__ = "logical_datasets"
    name: Mapped[str] = mapped_column(unique=True)
    description: Mapped[str] = mapped_column(default="", server_default="")
    source_snapshot: Mapped[list[dict[str, Any]]] = mapped_column(JSON)


class LogicalDatasetMemberRow(Base):
    __tablename__ = "logical_dataset_members"
    __table_args__ = (
        UniqueConstraint("dataset_id", "battery_id"),
        Index("ix_logical_dataset_member_battery", "battery_id"),
    )
    dataset_id: Mapped[str] = mapped_column(
        ForeignKey("logical_datasets.id", ondelete="CASCADE"), primary_key=True
    )
    ordinal: Mapped[int] = mapped_column(primary_key=True)
    battery_id: Mapped[str] = mapped_column(ForeignKey("batteries.id"))


class DocumentRow(Identity, Base):
    __tablename__ = "document_versions"
    __table_args__ = (UniqueConstraint("kind", "owner_id", "version"),)
    kind: Mapped[str]
    owner_id: Mapped[str]
    version: Mapped[int]
    schema_version: Mapped[int] = mapped_column(default=1, server_default="1")
    sha256: Mapped[str]
    storage_key: Mapped[str] = mapped_column(unique=True)
    payload: Mapped[dict[str, Any] | None] = mapped_column(JSON)


class SplitRow(Identity, Base):
    __tablename__ = "splits"
    __table_args__ = (
        Index("ix_split_logical_dataset", "logical_dataset_id"),
        Index("ix_split_created", "created_at", "id"),
    )
    name: Mapped[str]
    head_document_id: Mapped[str] = mapped_column(ForeignKey("document_versions.id"))
    logical_dataset_id: Mapped[str | None] = mapped_column(
        ForeignKey("logical_datasets.id", ondelete="SET NULL")
    )
    revision: Mapped[int] = mapped_column(default=1, server_default="1")
    origin: Mapped[str] = mapped_column(default="created", server_default="created")
    source_ref: Mapped[str | None] = mapped_column(unique=True)
    source_hash: Mapped[str | None]
    execution_ready: Mapped[bool] = mapped_column(Boolean, default=True, server_default="1")
    counts: Mapped[dict[str, int]] = mapped_column(JSON, default=dict, server_default="{}")
    resolution: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, server_default="{}")


class SplitSourceRow(Base):
    __tablename__ = "split_sources"
    __table_args__ = (Index("ix_split_source", "source_id", "document_id"),)
    document_id: Mapped[str] = mapped_column(
        ForeignKey("document_versions.id", ondelete="CASCADE"), primary_key=True
    )
    source_id: Mapped[str] = mapped_column(ForeignKey("data_sources.id"), primary_key=True)
    source_revision: Mapped[int]


class SplitMemberRow(Base):
    __tablename__ = "split_members"
    __table_args__ = (
        CheckConstraint("partition IN ('train','val','test')"),
        Index("ix_split_partition", "document_id", "partition", "ordinal"),
        Index("ix_member_battery", "battery_id"),
    )
    document_id: Mapped[str] = mapped_column(ForeignKey("document_versions.id"), primary_key=True)
    battery_id: Mapped[str] = mapped_column(ForeignKey("batteries.id"), primary_key=True)
    partition: Mapped[str]
    ordinal: Mapped[int]


class FederatedSplitRow(Identity, Base):
    """One versioned federated client partition with its shared val/test sets.

    ``base_split_id`` deliberately has no foreign key: a stored federated split
    is a materialized artifact and must remain readable after its source split
    is removed.  The pair is nullable because later imports need no base split.
    """

    __tablename__ = "federated_splits"
    __table_args__ = (
        UniqueConstraint("content_hash"),
        Index("ix_federated_split_dataset", "dataset"),
        Index("ix_federated_split_base", "base_split_id", "base_split_version"),
    )
    name: Mapped[str]
    dataset: Mapped[str]
    base_split_id: Mapped[str | None] = mapped_column(String(36))
    base_split_version: Mapped[int | None]
    content_hash: Mapped[str] = mapped_column(String(64))
    payload: Mapped[dict[str, Any]] = mapped_column(JSON)
    method: Mapped[str]
    seed: Mapped[int]
    client_count: Mapped[int]
    ratio: Mapped[float | None]
    alpha: Mapped[float | None]
    revision: Mapped[int] = mapped_column(default=1, server_default="1")
    updated_at: Mapped[str] = mapped_column(
        default=utc_now, server_default=text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    )


class DatasetStatisticsRow(Base):
    __tablename__ = "dataset_statistics"
    document_id: Mapped[str] = mapped_column(
        ForeignKey("document_versions.id", ondelete="CASCADE"), primary_key=True
    )
    schema_version: Mapped[int] = mapped_column(default=1, server_default="1")
    summary: Mapped[dict[str, Any]] = mapped_column(JSON)


class ExperimentRow(Identity, Base):
    """One experiment header.

    ``experiments.template_document_id`` still exists in databases created by
    migration 0008 but is not mapped: dropping it would rebuild the central
    experiments table and risk cascading deletes.  It stays unmapped until a
    dedicated table rebuild is planned.
    """

    __tablename__ = "experiments"
    __table_args__ = (
        CheckConstraint("kind IN ('train','evaluate','transfer')"),
        CheckConstraint(
            "state IN ('draft','queued','starting','running','stopping','succeeded','failed',"
            "'cancelled','stopped','needs_reconciliation')"
        ),
        Index("ix_experiment_state_created", "state", "created_at"),
        Index("ix_experiment_federated_split", "federated_split_id"),
    )
    name: Mapped[str]
    kind: Mapped[str] = mapped_column(default="train", server_default="train")
    state: Mapped[str] = mapped_column(default="draft", server_default="draft")
    revision: Mapped[int] = mapped_column(default=1, server_default="1")
    draft_document_id: Mapped[str] = mapped_column(ForeignKey("document_versions.id"))
    frozen_document_id: Mapped[str | None] = mapped_column(ForeignKey("document_versions.id"))
    split_document_id: Mapped[str | None] = mapped_column(ForeignKey("document_versions.id"))
    federated_split_id: Mapped[str | None] = mapped_column(String(36))
    source_split_document_id: Mapped[str | None] = mapped_column(ForeignKey("document_versions.id"))
    target_split_document_id: Mapped[str | None] = mapped_column(ForeignKey("document_versions.id"))
    checkpoint_id: Mapped[str | None] = mapped_column(
        ForeignKey("artifacts.id", use_alter=True, name="fk_experiment_checkpoint")
    )


class ExperimentQueryRow(Base):
    __tablename__ = "experiment_queries"
    __table_args__ = tuple(
        Index(
            f"ix_experiment_query_{field}",
            text(f"lower({field})"),
            "experiment_id",
            "created_at",
        )
        for field in ("source_id", "split_id", "model_type", "task_type", "requested_device")
    ) + (
        Index(
            "ix_experiment_domains",
            text("lower(source_domain)"),
            text("lower(target_domain)"),
            "experiment_id",
        ),
    )
    experiment_id: Mapped[str] = mapped_column(
        ForeignKey("experiments.id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[str] = mapped_column(ForeignKey("document_versions.id"))
    source_id: Mapped[str | None]
    split_id: Mapped[str | None]
    model_type: Mapped[str | None]
    task_type: Mapped[str | None]
    requested_device: Mapped[str | None]
    source_domain: Mapped[str | None]
    target_domain: Mapped[str | None]
    created_at: Mapped[str]


class ValidatedInputRow(Base):
    __tablename__ = "validated_inputs"
    __table_args__ = (
        Index("ix_validated_input_checkpoint", "checkpoint_bundle_id"),
        Index("ix_validated_input_federated_split", "federated_split_id"),
    )
    experiment_id: Mapped[str] = mapped_column(
        ForeignKey("experiments.id", ondelete="CASCADE"), primary_key=True
    )
    version: Mapped[int] = mapped_column(primary_key=True)
    config_text: Mapped[str]
    split_text: Mapped[str]
    config_sha256: Mapped[str]
    split_sha256: Mapped[str]
    split_id: Mapped[str | None]
    split_version: Mapped[int | None]
    # Deliberately not a foreign key: federated splits stay immutable and may be
    # deleted without rewriting an experiment draft, which then fails validation.
    federated_split_id: Mapped[str | None] = mapped_column(String(36))
    config: Mapped[dict[str, Any]] = mapped_column(JSON)
    split: Mapped[dict[str, Any]] = mapped_column(JSON)
    split_counts: Mapped[dict[str, int] | None] = mapped_column(JSON)
    receipt: Mapped[dict[str, Any]] = mapped_column(JSON)
    provider_commit: Mapped[str]
    # Deliberately not a foreign key: a draft keeps the dangling identity after the
    # bundle is deleted and then fails validation with checkpoint_missing.
    checkpoint_bundle_id: Mapped[str | None] = mapped_column(String(36))
    created_at: Mapped[str] = mapped_column(default=utc_now)


class ValidatedSplitMemberRow(Base):
    __tablename__ = "validated_split_members"
    __table_args__ = (
        ForeignKeyConstraint(
            ["experiment_id", "version"],
            ["validated_inputs.experiment_id", "validated_inputs.version"],
            ondelete="CASCADE",
        ),
        CheckConstraint("partition IN ('train','val','test')"),
        Index("ix_validated_member_file", "file_name"),
    )
    experiment_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    partition: Mapped[str] = mapped_column(primary_key=True)
    ordinal: Mapped[int] = mapped_column(primary_key=True)
    file_name: Mapped[str]


class ExecutionRow(Base):
    __tablename__ = "executions"
    __table_args__ = (
        Index(
            "ix_execution_waiting_queue",
            "queue_order",
            "experiment_id",
            sqlite_where=text("cleared_at IS NULL"),
        ),
    )
    experiment_id: Mapped[str] = mapped_column(
        ForeignKey("experiments.id", ondelete="CASCADE"), primary_key=True
    )
    intent_id: Mapped[str] = mapped_column(unique=True)
    queue_order: Mapped[int] = mapped_column(unique=True)
    queued_at: Mapped[str] = mapped_column(default=utc_now)
    requested_device: Mapped[str]
    effective_device: Mapped[str | None]
    prepared: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    prepare_receipt: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    receipt: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    started_at: Mapped[str | None]
    finished_at: Mapped[str | None]
    stop_requested_at: Mapped[str | None]
    stop_stage: Mapped[str | None]
    stop_deadline: Mapped[float | None]
    exit_code: Mapped[int | None]
    error: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    owner_node: Mapped[str | None]
    claim_request_id: Mapped[str | None] = mapped_column(unique=True)
    claim_token: Mapped[str | None] = mapped_column(unique=True)
    actual_device: Mapped[str | None]
    actual_gpu_uuid: Mapped[str | None]
    cleared_at: Mapped[str | None]


class WorkerNodeRow(Base):
    __tablename__ = "worker_nodes"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    last_seen_at: Mapped[str]
    resources: Mapped[dict[str, Any]] = mapped_column(JSON)


class ResourceSnapshotRow(Identity, Base):
    __tablename__ = "resource_snapshots"
    __table_args__ = (
        Index("ix_resource_node_time", "node_id", "created_at"),
        Index("ix_resource_snapshot_created_at", "created_at"),
    )
    node_id: Mapped[str] = mapped_column(ForeignKey("worker_nodes.id"))
    resources: Mapped[dict[str, Any]] = mapped_column(JSON)


class SchedulerJobRow(Identity, Base):
    """Persisted background work admitted by the scheduler (for example an index build)."""

    __tablename__ = "jobs"
    __table_args__ = (
        CheckConstraint("kind IN ('analysis_index')"),
        CheckConstraint(
            "state IN ('queued','starting','running','pausing','paused',"
            "'succeeded','failed','cancelled')"
        ),
        Index("ix_scheduler_job_state_created", "state", "created_at"),
        Index(
            "ix_scheduler_job_live",
            "kind",
            unique=True,
            sqlite_where=text("state IN ('queued','starting','running','pausing','paused')"),
        ),
    )
    kind: Mapped[str]
    state: Mapped[str] = mapped_column(default="queued", server_default="queued")
    force: Mapped[bool] = mapped_column(default=False, server_default=text("0"))
    requested_source_ids: Mapped[list[str] | None] = mapped_column(JSON)
    progress: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    error: Mapped[str | None]
    started_at: Mapped[str | None]
    finished_at: Mapped[str | None]
    cleared_at: Mapped[str | None]


class OperationLogRow(Identity, Base):
    """Append-only record of user-visible operations.

    There is no login yet, so ``actor`` stays null; rows can be pruned later
    without affecting any source record.
    """

    __tablename__ = "operation_logs"
    __table_args__ = (
        Index("ix_operation_log_created_at", "created_at"),
        Index("ix_operation_log_category", "category", "created_at"),
    )
    category: Mapped[str]
    action: Mapped[str]
    target_kind: Mapped[str]
    target_id: Mapped[str | None]
    target_name: Mapped[str | None]
    summary: Mapped[str]
    detail: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, server_default="{}")
    actor: Mapped[str | None]


class InstalledBundleRow(Base):
    """One installed bundle version; at most one version of an id is active.

    Stage 0 only reads this table.  Installation and activation write it in a
    later stage; the composite key keeps old versions available for reruns.
    """

    __tablename__ = "installed_bundles"
    __table_args__ = (
        Index(
            "ix_installed_bundle_active",
            "id",
            unique=True,
            sqlite_where=text("active = 1"),
        ),
        Index("ix_installed_bundle_updated_at", "updated_at"),
    )
    id: Mapped[str] = mapped_column(String(200), primary_key=True)
    version: Mapped[str] = mapped_column(String(100), primary_key=True)
    manifest_sha256: Mapped[str] = mapped_column(String(64))
    source: Mapped[str]
    source_ref: Mapped[str | None]
    enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    active: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    permissions: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, server_default="{}")
    settings: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, server_default="{}")
    host_api: Mapped[str]
    status: Mapped[str] = mapped_column(default="installed", server_default="installed")
    last_error: Mapped[str | None]
    installed_at: Mapped[str] = mapped_column(
        default=utc_now, server_default=text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    )
    updated_at: Mapped[str] = mapped_column(
        default=utc_now, server_default=text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    )


class ExecutionEventRow(Base):
    __tablename__ = "execution_events"
    __table_args__ = (UniqueConstraint("experiment_id", "event_id"),)
    experiment_id: Mapped[str] = mapped_column(
        ForeignKey("experiments.id", ondelete="CASCADE"), primary_key=True
    )
    event_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    kind: Mapped[str]
    claim_token: Mapped[str]
    created_at: Mapped[str] = mapped_column(default=utc_now)


class ComponentRow(Identity, Base):
    __tablename__ = "components"
    __table_args__ = (UniqueConstraint("provider_commit", "scope", "type"),)
    provider_commit: Mapped[str]
    scope: Mapped[str]
    type: Mapped[str]
    source_hash: Mapped[str | None]
    origin: Mapped[str]
    resource_ref: Mapped[str | None]
    descriptor: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)


class ComponentStateRow(Base):
    """Platform-owned lifecycle state for a component type.

    The provider runtime stays the source of truth for installed sources; this
    table only records whether a scope/type is disabled or tombstoned so the
    catalog can enforce the lifecycle without rewriting provider files.
    """

    __tablename__ = "component_states"
    scope: Mapped[str] = mapped_column(String(100), primary_key=True)
    type: Mapped[str] = mapped_column(String(200), primary_key=True)
    disabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    deleted: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")
    updated_at: Mapped[str] = mapped_column(
        default=utc_now, server_default=text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    )


class ArtifactRow(Identity, Base):
    __tablename__ = "artifacts"
    __table_args__ = (UniqueConstraint("experiment_id", "relative_key"),)
    experiment_id: Mapped[str | None] = mapped_column(
        ForeignKey("experiments.id", ondelete="SET NULL")
    )
    component_id: Mapped[str | None] = mapped_column(ForeignKey("components.id"))
    origin: Mapped[str]
    kind: Mapped[str]
    name: Mapped[str]
    relative_key: Mapped[str]
    sha256: Mapped[str | None]
    size: Mapped[int | None]
    availability: Mapped[str] = mapped_column(default="available")
    is_directory: Mapped[bool] = mapped_column(default=False)


class CheckpointBundleRow(Identity, Base):
    """One managed directory of weights and optional label scalers."""

    __tablename__ = "checkpoint_bundles"
    __table_args__ = (
        Index("ix_checkpoint_bundle_component", "component_id"),
        Index("ix_checkpoint_bundle_source", "source_experiment_id"),
    )
    name: Mapped[str]
    description: Mapped[str] = mapped_column(default="", server_default="")
    component_id: Mapped[str | None] = mapped_column(ForeignKey("components.id"))
    model_type: Mapped[str | None]
    model_params: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    origin: Mapped[str]
    source_experiment_id: Mapped[str | None] = mapped_column(
        ForeignKey("experiments.id", ondelete="SET NULL")
    )
    relative_key: Mapped[str] = mapped_column(unique=True)


class CheckpointBundleFileRow(Base):
    __tablename__ = "checkpoint_bundle_files"
    __table_args__ = (Index("ix_checkpoint_file_sha", "sha256"),)
    bundle_id: Mapped[str] = mapped_column(
        ForeignKey("checkpoint_bundles.id", ondelete="CASCADE"), primary_key=True
    )
    role: Mapped[str] = mapped_column(primary_key=True)
    name: Mapped[str]
    relative_key: Mapped[str]
    sha256: Mapped[str]
    size: Mapped[int]


class ResultRow(Base):
    __tablename__ = "results"
    experiment_id: Mapped[str] = mapped_column(
        ForeignKey("experiments.id", ondelete="CASCADE"), primary_key=True
    )
    head_document_id: Mapped[str | None] = mapped_column(ForeignKey("document_versions.id"))
    source_artifact_id: Mapped[str | None] = mapped_column(ForeignKey("artifacts.id"))
    import_status: Mapped[str] = mapped_column(default="unavailable")
    error: Mapped[str | None]


class MetricRow(Identity, Base):
    __tablename__ = "metrics"
    __table_args__ = (
        UniqueConstraint(
            "experiment_id",
            "record_type",
            "source_artifact_id",
            "generation",
            "record_offset",
            "stage",
            "name",
        ),
        Index("ix_metric_query", "experiment_id", "record_type", "stage", "epoch", "name"),
    )
    experiment_id: Mapped[str] = mapped_column(ForeignKey("experiments.id", ondelete="CASCADE"))
    record_type: Mapped[str]
    source_document_id: Mapped[str | None] = mapped_column(ForeignKey("document_versions.id"))
    source_artifact_id: Mapped[str] = mapped_column(ForeignKey("artifacts.id"))
    generation: Mapped[int]
    record_offset: Mapped[int]
    epoch: Mapped[int | None]
    stage: Mapped[str]
    name: Mapped[str]
    value: Mapped[float | None]
    unit: Mapped[str]
    granularity: Mapped[str]


class IngestionCursorRow(Identity, Base):
    __tablename__ = "ingestion_cursors"
    __table_args__ = (UniqueConstraint("experiment_id", "artifact_kind"),)
    experiment_id: Mapped[str] = mapped_column(ForeignKey("experiments.id", ondelete="CASCADE"))
    artifact_kind: Mapped[str]
    file_identity: Mapped[str]
    generation: Mapped[int] = mapped_column(default=1)
    byte_offset: Mapped[int] = mapped_column(default=0)
    source_hash: Mapped[str | None]
    revision: Mapped[int] = mapped_column(default=1)


class QueueSequenceRow(Base):
    __tablename__ = "queue_sequence"
    id: Mapped[int] = mapped_column(primary_key=True)
    value: Mapped[int] = mapped_column(default=0)


class AnalysisRunRow(Identity, Base):
    """User-visible history of one analysis execution.

    Index runs point at the scheduler job that executes them and finalize their
    state/result when that job becomes terminal. Domain-shift analyses are
    synchronous and store their complete result here. Archiving only stamps
    ``archived_at``; the row, its result and the underlying data stay.
    """

    __tablename__ = "analysis_runs"
    __table_args__ = (
        CheckConstraint(
            "kind IN ('battery_index','domain_shift')",
            name="ck_analysis_run_kind",
        ),
        CheckConstraint(
            "state IN ('queued','running','paused','succeeded','failed','cancelled')",
            name="ck_analysis_run_state",
        ),
        Index("ix_analysis_run_created_at", "created_at"),
        Index("ix_analysis_run_kind_created_at", "kind", "created_at"),
        Index("ix_analysis_run_archived_at", "archived_at"),
        Index("ix_analysis_run_scheduler_job", "scheduler_job_id"),
        Index(
            "ix_analysis_run_live_kind_created",
            "kind",
            "created_at",
            "id",
            sqlite_where=text("archived_at IS NULL"),
        ),
    )
    kind: Mapped[str]
    title: Mapped[str]
    state: Mapped[str] = mapped_column(default="queued", server_default="queued")
    progress_done: Mapped[int] = mapped_column(default=0, server_default="0")
    progress_total: Mapped[int] = mapped_column(default=0, server_default="0")
    progress_unit: Mapped[str | None]
    params: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, server_default="{}")
    result: Mapped[dict[str, Any] | None] = mapped_column(JSON)
    summary: Mapped[str | None]
    error: Mapped[str | None]
    scheduler_job_id: Mapped[str | None] = mapped_column(String(64))
    started_at: Mapped[str | None]
    finished_at: Mapped[str | None]
    archived_at: Mapped[str | None]


class BatteryAnalysisRow(Base):
    """Content-addressed summary of one battery file, written only by the worker."""

    __tablename__ = "battery_analyses"
    content_sha256: Mapped[str] = mapped_column(String(64), primary_key=True)
    schema_version: Mapped[int] = mapped_column(default=1, server_default="1")
    status: Mapped[str] = mapped_column(default="ready", server_default="ready")
    error: Mapped[str | None]
    metadata_json: Mapped[dict[str, Any]] = mapped_column(
        "metadata", JSON, default=dict, server_default="{}"
    )
    cycles: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, server_default="{}")
    trajectory: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, server_default="{}")
    details: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict, server_default="{}")
    first_discharge_ah: Mapped[float | None]
    nominal_window_ah: Mapped[float | None]
    cycle_count: Mapped[int] = mapped_column(default=0, server_default="0")
    cycle_min: Mapped[int | None]
    cycle_max: Mapped[int | None]
    valid_discharge_points: Mapped[int] = mapped_column(default=0, server_default="0")
    created_at: Mapped[str] = mapped_column(
        default=utc_now, server_default=text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    )


class BatteryAnalysisStatusRow(Base):
    """Link one indexed battery identity to the content identity it was analyzed as.

    ``job_id`` and ``job_outcome`` record which analysis index job claimed this
    battery and how it fared (``pending``, ``done`` or ``skipped``). Storing the
    membership beside the status row means a finished task updates both in the
    same upsert, and a restart can rebuild the job counters without memory.
    """

    __tablename__ = "battery_analysis_status"
    __table_args__ = (
        Index("ix_battery_analysis_status_job", "job_id", "job_outcome"),
        Index("ix_battery_analysis_status_content", "content_sha256"),
    )
    battery_id: Mapped[str] = mapped_column(
        ForeignKey("batteries.id", ondelete="CASCADE"), primary_key=True
    )
    content_sha256: Mapped[str | None] = mapped_column(String(64))
    file_stamp: Mapped[list[int] | None] = mapped_column(JSON)
    state: Mapped[str] = mapped_column(default="queued", server_default="queued")
    error: Mapped[str | None]
    job_id: Mapped[str | None] = mapped_column(String(64))
    job_outcome: Mapped[str | None]
    updated_at: Mapped[str] = mapped_column(default=utc_now)


class AnalysisJobScopeRow(Base):
    """Single-row pointer to the analysis index job whose counters are current."""

    __tablename__ = "analysis_job_scope"
    id: Mapped[int] = mapped_column(primary_key=True)
    job_id: Mapped[str | None] = mapped_column(String(64))
    updated_at: Mapped[str] = mapped_column(
        default=utc_now, server_default=text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    )


class BatteryCycleCacheRow(Base):
    """Rebuildable per-cycle projections keyed by content and request parameters."""

    __tablename__ = "battery_cycle_caches"
    __table_args__ = (CheckConstraint("kind IN ('samples','incremental')"),)
    content_sha256: Mapped[str] = mapped_column(
        ForeignKey("battery_analyses.content_sha256", ondelete="CASCADE"), primary_key=True
    )
    kind: Mapped[str] = mapped_column(primary_key=True)
    params_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    cycle: Mapped[int] = mapped_column(primary_key=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON)
    created_at: Mapped[str] = mapped_column(
        default=utc_now, server_default=text("(strftime('%Y-%m-%dT%H:%M:%fZ','now'))")
    )

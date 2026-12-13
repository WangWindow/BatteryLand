"""Verify that committed inputs still match the validated execution request.

The coordinator supplies one :class:`PreflightContext`; the checks never reach
back into the coordinator.  They run after a shared workspace has been verified
and before the provider control channel prepares a run, and never mutate the
filesystem.
"""

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path

from batteryland.common.errors import DomainError
from batteryland.common.types import Record
from batteryland.providers.deeplatform.constants import requires_checkpoint
from batteryland.providers.deeplatform.federated.registry import is_federated_config
from batteryland.providers.deeplatform.runtime.workspace import verify_workspace
from batteryland.providers.deeplatform.validation import policy
from batteryland.storage.roots import StorageRoots


@dataclass(frozen=True, slots=True)
class PreflightContext:
    """Explicit locations and stage expectations for one preflight."""

    roots: StorageRoots
    runtime: Path
    provider_data_root: Path
    expected_split_path: Path | None = None
    expected_experiment_id: str | None = None
    # A federated client keeps the room's federated task type but trains on its
    # own split, so its preflight must check the data the room preflight skips.
    federated_client: bool = False


def verify_preflight(context: PreflightContext, config: Record, resources: Record) -> None:
    """Refuse a run whose committed inputs no longer match the validation."""
    mate = config.get("mate")
    device = mate.get("device") if isinstance(mate, dict) else None
    if not isinstance(device, str) or not re.fullmatch(r"cpu|cuda:\d+", device):
        raise DomainError("unsupported_device", "An explicit cpu or cuda:N device is required")
    if resources.get("kind", "train") != "train":
        raise DomainError(
            "unsupported_capability",
            "Dedicated evaluation and transfer tasks are not yet declared by this provider",
        )
    _preflight_checkpoint(context, config, resources)
    if is_federated_config(config) and not context.federated_client:
        # A federated room holds no data yet: every client chooses its own
        # logical dataset when it joins, so there is no split to verify.
        return

    factory = policy.battery_factory(config)
    selected = resources.get("splits", {}).get("split")
    if factory is None:
        if not selected:
            return
        reference = selected.get("provider_split")
        if not isinstance(reference, dict) or not policy.is_builtin_split(
            context.runtime, reference
        ):
            raise DomainError(
                "unsupported_capability",
                "Custom BatteryLife splits require a BatteryLife data factory",
            )
        return
    if not selected:
        raise DomainError(
            "integration_precondition_failed",
            "Register and bind a dataset split before execution",
        )
    reference = selected.get("provider_split")
    if not isinstance(reference, dict):
        raise DomainError("invalid_input", "Split resource has no provider split")

    decision = policy.evaluate(
        config,
        reference,
        policy.SplitFacts(
            builtin=policy.is_builtin_split(context.runtime, reference),
            managed_split_path=context.expected_split_path,
        ),
    )
    if not decision.supported:
        raise decision.rejection()
    expected_split_path = context.expected_split_path
    if decision.platform_managed_split and expected_split_path is not None:
        _verify_managed_split(context, config, reference, expected_split_path)

    _verify_data_pool(context, selected)
    _verify_members(context, selected)


def _preflight_checkpoint(context: PreflightContext, config: Record, resources: Record) -> None:
    checkpoint = resources.get("checkpoint")
    federated = is_federated_config(config)
    if not requires_checkpoint(config):
        if checkpoint is None:
            return
        if not federated:
            raise DomainError(
                "integration_precondition_failed",
                "A checkpoint was staged for a task that does not read one",
            )
    if not isinstance(checkpoint, dict) or not isinstance(checkpoint.get("bundle_id"), str):
        raise DomainError(
            "integration_precondition_failed", "Checkpoint inputs were not materialized"
        )
    if context.expected_experiment_id is None:
        raise DomainError("integration_precondition_failed", "Checkpoint inputs have no experiment")
    expected = context.roots.pretrain(context.expected_experiment_id)
    declared = config.get("mate", {}).get("pretrain_path")
    if requires_checkpoint(config) and declared != str(expected):
        raise DomainError(
            "integration_precondition_failed",
            "Execution config does not reference its managed checkpoint directory",
        )
    if expected.is_symlink() or not expected.is_dir():
        raise DomainError(
            "integration_precondition_failed",
            "Execution config does not reference its managed checkpoint directory",
        )
    files = checkpoint.get("files")
    if not isinstance(files, list) or not files:
        raise DomainError(
            "integration_precondition_failed", "Checkpoint file identities are missing"
        )
    roles = set()
    for item in files:
        if not isinstance(item, dict):
            raise DomainError(
                "integration_precondition_failed", "Checkpoint file identities are invalid"
            )
        role, name, checksum, size = (
            item.get("role"),
            item.get("name"),
            item.get("sha256"),
            item.get("size"),
        )
        if (
            not isinstance(role, str)
            or not isinstance(name, str)
            or Path(name).name != name
            or not isinstance(checksum, str)
            or type(size) is not int
            or size < 0
        ):
            raise DomainError(
                "integration_precondition_failed", "Checkpoint file identities are invalid"
            )
        path = expected / name
        if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
            raise DomainError(
                "integration_precondition_failed", "A staged checkpoint file is missing"
            )
        with path.open("rb") as content:
            if hashlib.file_digest(content, "sha256").hexdigest() != checksum:
                raise DomainError(
                    "integration_precondition_failed",
                    "A staged checkpoint file differs from its identity",
                )
        roles.add(role)
    if "weights" not in roles or not (expected / "model.safetensors").is_file():
        raise DomainError(
            "integration_precondition_failed", "Checkpoint weights are not usable by the task"
        )


def _verify_managed_split(
    context: PreflightContext,
    config: Record,
    reference: Record,
    expected_split_path: Path,
) -> None:
    factory = policy.battery_factory(config)
    parameters = factory.get("params", {}) if factory is not None else {}
    split_file = parameters.get("split_file") if isinstance(parameters, dict) else None
    expected = expected_split_path
    managed_experiment = (
        context.roots.experiment(context.expected_experiment_id)
        if context.expected_experiment_id
        else None
    )
    managed_split = (
        context.roots.input_file(context.expected_experiment_id, "split.json")
        if context.expected_experiment_id
        else None
    )
    if (
        split_file != str(expected)
        or expected.is_symlink()
        or managed_experiment is None
        or expected != managed_split
        or not expected.resolve().is_relative_to(managed_experiment)
    ):
        raise DomainError(
            "integration_precondition_failed",
            "Execution config does not reference its managed split file",
        )
    try:
        readable = (
            expected.is_file()
            and not (expected.stat().st_mode & 0o222)
            and json.loads(expected.read_text(encoding="utf-8")) == reference
        )
    except OSError, ValueError:
        readable = False
    if not readable:
        raise DomainError(
            "integration_precondition_failed",
            "Managed split file is missing, writable or differs from the validated split",
        )


def _verify_data_pool(context: PreflightContext, selected: Record) -> None:
    shared = selected.get("workspace")
    if shared is not None:
        root_value = selected.get("workspace_root")
        fingerprint = selected.get("workspace_fingerprint")
        if (
            not isinstance(shared, str)
            or not isinstance(root_value, str)
            or not isinstance(fingerprint, str)
        ):
            raise DomainError(
                "integration_precondition_failed", "Shared workspace identity is missing"
            )
        root = Path(root_value).resolve()
        workspace = Path(shared)
        expected = (root / fingerprint).resolve()
        if (
            workspace != expected
            or workspace.is_symlink()
            or not workspace.is_dir()
            or workspace.parent != root
        ):
            raise DomainError(
                "integration_precondition_failed",
                "Shared data workspace is outside its managed root",
            )
        verify_workspace(workspace, selected, context.provider_data_root)
        return
    # Experiments prepared before shared workspaces keep their own workspace;
    # ``prepare`` stages its ``data/`` pool before this check because the managed
    # factory reads ``root_path/data`` rather than the legacy ``data-pool``.
    workspace = (
        context.roots.experiment_workspace(context.expected_experiment_id)
        if context.expected_experiment_id
        else None
    )
    if workspace is None or workspace.is_symlink():
        raise DomainError(
            "integration_precondition_failed", "Training data pool is outside its managed root"
        )
    if not workspace.is_dir():
        raise DomainError(
            "integration_precondition_failed",
            "The per-experiment training data pool is unavailable",
        )


def _verify_members(context: PreflightContext, selected: Record) -> None:
    members = selected.get("batteries")
    if not isinstance(members, list) or not members:
        raise DomainError("integration_precondition_failed", "Training split has no file map")
    shared = selected.get("workspace")
    if isinstance(shared, str):
        pool = Path(shared) / "data"
    elif context.expected_experiment_id:
        pool = context.roots.experiment_workspace(context.expected_experiment_id) / "data"
    else:
        pool = Path(str(selected.get("data_pool")))
    if pool.is_symlink():
        raise DomainError("integration_precondition_failed", "Training data pool is unsafe")
    seen_names: set[str] = set()
    for member in members:
        name = member.get("file_name")
        source_path = member.get("source_path")
        if not isinstance(name, str) or name in seen_names or not isinstance(source_path, str):
            raise DomainError(
                "integration_precondition_failed", "Training split file map is invalid"
            )
        seen_names.add(name)
        link = pool / name
        try:
            target = link.resolve(strict=True)
            expected_source = Path(source_path).resolve(strict=True)
        except OSError as exc:
            raise DomainError(
                "integration_precondition_failed", "A staged battery file is missing"
            ) from exc
        if not link.is_symlink() or target != expected_source or not target.is_file():
            raise DomainError(
                "integration_precondition_failed",
                "A staged battery file differs from its source",
            )

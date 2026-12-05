"""Task semantics that gate checkpoint binding and result registration.

The provider registers task classes by name; BatteryLand owns the policy for what
each task needs.  Keep the policy here instead of scattering task-name checks
through the services.
"""

from copy import deepcopy
from dataclasses import dataclass
from typing import Any

# Provider components may reference ``@pretrain_path`` while their constructor
# signature is validated.  The real path is injected at execution time, so
# structure validation only needs a resolvable placeholder.
BOUND_CHECKPOINT_PLACEHOLDER = "/batteryland/managed/checkpoint"


@dataclass(frozen=True)
class TaskKind:
    """What a task needs from the platform and what it produces."""

    kind: str
    requires_checkpoint: bool
    evaluation_only: bool


TRAIN = TaskKind("train", requires_checkpoint=False, evaluation_only=False)
FINETUNE = TaskKind("finetune", requires_checkpoint=True, evaluation_only=False)
EVALUATE = TaskKind("evaluate", requires_checkpoint=True, evaluation_only=True)

# Tasks whose names are known to BatteryLand.  Any other registered provider task
# is treated as a neutral training task: it runs without a checkpoint and may
# produce a new bundle.  A future provider task that reads a checkpoint must be
# added here; tests/unit/test_task_kinds.py guards against forgetting one.
TASK_KINDS: dict[str, TaskKind] = {
    "batteryliferun": TRAIN,
    "batterylifefinetune": FINETUNE,
    "batterylifeevaluate": EVALUATE,
    "lpft": FINETUNE,
}
DEFAULT_TASK_KIND = TRAIN


def task_type(config: dict[str, Any]) -> str:
    task = config.get("task")
    if not isinstance(task, dict):
        return ""
    value = task.get("type")
    return str(value).casefold() if isinstance(value, str) else ""


def task_kind(name: str | None) -> TaskKind:
    if not isinstance(name, str):
        return DEFAULT_TASK_KIND
    return TASK_KINDS.get(name.casefold(), DEFAULT_TASK_KIND)


def kind_for_config(config: dict[str, Any]) -> TaskKind:
    return task_kind(task_type(config))


def requires_checkpoint(config: dict[str, Any]) -> bool:
    return kind_for_config(config).requires_checkpoint


def evaluation_only(config: dict[str, Any]) -> bool:
    return kind_for_config(config).evaluation_only


def with_pretrain_placeholder(config: dict[str, Any]) -> dict[str, Any]:
    """Resolve ``@pretrain_path`` for structure validation of checkpoint tasks."""
    if not requires_checkpoint(config):
        return config
    value = deepcopy(config)
    mate = value.get("mate")
    if isinstance(mate, dict):
        mate["pretrain_path"] = BOUND_CHECKPOINT_PLACEHOLDER
    return value

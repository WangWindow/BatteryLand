"""Task families that read a platform-managed checkpoint before running."""

from typing import Any

CHECKPOINT_TASKS = frozenset({"batterylifeevaluate", "batterylifefinetune"})


def task_type(config: dict[str, Any]) -> str:
    task = config.get("task")
    if not isinstance(task, dict):
        return ""
    value = task.get("type")
    return str(value).casefold() if isinstance(value, str) else ""


def requires_checkpoint(config: dict[str, Any]) -> bool:
    return task_type(config) in CHECKPOINT_TASKS

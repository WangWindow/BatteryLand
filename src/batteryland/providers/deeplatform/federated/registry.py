"""Install the federated task into the framework's in-process task registry.

The provider's task table stays untouched: the runner and the warm validation
bridge both call this one helper, so structure validation resolves exactly the
class that execution will build.  Importing this module stays cheap; the task
class (and torch) is imported only when installation runs.
"""

from __future__ import annotations

from typing import Any

from batteryland.providers.deeplatform.federated.config import TASK_TYPE


def is_federated_config(config: Any) -> bool:
    """Whether a parsed config names the federated task (case-insensitive)."""
    task = config.get("task") if isinstance(config, dict) else None
    declared = task.get("type") if isinstance(task, dict) else None
    return isinstance(declared, str) and declared.casefold() == TASK_TYPE.casefold()


def install_federated_task() -> None:
    """Register :class:`FederatedTask` as the task type in this interpreter."""
    from core.register.registryhub import R

    from batteryland.providers.deeplatform.federated.task import FederatedTask

    R.task._store[TASK_TYPE.casefold()] = FederatedTask


def install_federated_client_task() -> None:
    """Register :class:`FederatedClientTask` under the same task type."""
    from core.register.registryhub import R

    from batteryland.providers.deeplatform.federated.client import FederatedClientTask

    R.task._store[TASK_TYPE.casefold()] = FederatedClientTask


def install_federated_task_for(config: Any) -> bool:
    """Install the federated task only when ``config`` names it.

    Returns:
        Whether the task was installed.
    """
    if not is_federated_config(config):
        return False
    install_federated_task()
    return True

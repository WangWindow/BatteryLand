from pathlib import Path

from batteryland.common.errors import DomainError
from batteryland.common.storage import experiment_directory

__all__ = ["experiment_directory", "storage_key"]


def storage_key(storage_root: Path, path: Path) -> str:
    try:
        return path.resolve().relative_to(storage_root.resolve()).as_posix()
    except ValueError as exc:
        raise DomainError("invalid_input", "Experiment file is outside managed storage") from exc

"""Filesystem ownership for checkpoint bundle directories."""

import hashlib
import shutil
from pathlib import Path
from typing import BinaryIO

from batteryland.common.atomic import copy_hashed, publish_once
from batteryland.common.errors import DomainError
from batteryland.common.storage import contained_path
from batteryland.db.contracts import Record

WEIGHT_SUFFIXES = frozenset({".safetensors", ".pth", ".pt"})
SCALER_ROLES = ("label_scaler", "life_class_scaler")


def weights_name(filename: str) -> str:
    suffix = Path(filename).suffix.casefold()
    if suffix == ".safetensors":
        return "model.safetensors"
    if suffix in {".pth", ".pt"}:
        return "model.pth"
    raise DomainError("invalid_input", "Weights must be a .safetensors, .pth or .pt file")


class CheckpointFiles:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()

    def directory(self, identity: str) -> Path:
        if not identity or identity in {".", ".."} or Path(identity).name != identity:
            raise DomainError("invalid_input", "Checkpoint identity is invalid")
        path = self.root / identity
        if path.is_symlink():
            raise DomainError("invalid_input", "Checkpoint directory is unsafe")
        return path

    @staticmethod
    def _safe_name(filename: str) -> str:
        name = Path(filename).name
        if not name or name in {".", ".."} or "\x00" in name:
            raise DomainError("invalid_input", "Upload needs a plain file name")
        return name

    def save_stream(self, stream: BinaryIO, directory: Path, filename: str, limit: int) -> Record:
        name = self._safe_name(filename)
        directory.mkdir(parents=True, exist_ok=True)
        if directory.is_symlink():
            raise DomainError("invalid_input", "Checkpoint directory is unsafe")
        target = directory / name
        digest, size = copy_hashed(
            stream,
            target,
            limit=limit,
            limit_message="Checkpoint upload exceeds the configured size limit",
            empty_message="Checkpoint files must not be empty",
        )
        return {
            "name": name,
            "relative_key": target.relative_to(self.root).as_posix(),
            "sha256": digest,
            "size": size,
        }

    def copy_file(self, source: Path, directory: Path, filename: str) -> Record:
        if source.is_symlink() or not source.is_file():
            raise DomainError("not_found", "Checkpoint source file is unavailable")
        name = self._safe_name(filename)
        directory.mkdir(parents=True, exist_ok=True)
        target = directory / name
        with source.open("rb") as content:
            digest, size = copy_hashed(content, target, chunk_size=1024 * 1024)
        try:
            relative_key = target.relative_to(self.root).as_posix()
        except ValueError:
            relative_key = ""
        return {
            "name": name,
            "relative_key": relative_key,
            "sha256": digest,
            "size": size,
        }

    def write_bytes(self, directory: Path, filename: str, content: bytes) -> Record:
        name = self._safe_name(filename)
        directory.mkdir(parents=True, exist_ok=True)
        target = directory / name
        digest = hashlib.sha256(content).hexdigest()
        publish_once(target, content, mode=0o600, fsync=True)
        return {
            "name": name,
            "relative_key": target.relative_to(self.root).as_posix(),
            "sha256": digest,
            "size": len(content),
        }

    def resolve(self, relative_key: str) -> Path:
        path = contained_path(self.root, relative_key)
        if not path.is_file():
            raise DomainError("not_found", "Checkpoint file is unavailable")
        return path

    def remove(self, identity: str) -> None:
        path = self.directory(identity)
        if path.is_dir():
            shutil.rmtree(path, ignore_errors=True)

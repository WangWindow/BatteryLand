"""Filesystem ownership for checkpoint bundle directories."""

import hashlib
import os
import shutil
import tempfile
from pathlib import Path
from typing import BinaryIO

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


def scaler_name(role: str) -> str:
    if role not in SCALER_ROLES:
        raise DomainError("invalid_input", "Unknown scaler role")
    return role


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
        temporary: Path | None = None
        digest = hashlib.sha256()
        size = 0
        try:
            with tempfile.NamedTemporaryFile(dir=directory, delete=False) as output:
                temporary = Path(output.name)
                while chunk := stream.read(65536):
                    size += len(chunk)
                    if size > limit:
                        raise DomainError(
                            "invalid_input", "Checkpoint upload exceeds the configured size limit"
                        )
                    digest.update(chunk)
                    output.write(chunk)
                if not size:
                    raise DomainError("invalid_input", "Checkpoint files must not be empty")
                output.flush()
                os.fsync(output.fileno())
            os.link(temporary, target)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
        return {
            "name": name,
            "relative_key": target.relative_to(self.root).as_posix(),
            "sha256": digest.hexdigest(),
            "size": size,
        }

    def copy_file(self, source: Path, directory: Path, filename: str) -> Record:
        if source.is_symlink() or not source.is_file():
            raise DomainError("not_found", "Checkpoint source file is unavailable")
        name = self._safe_name(filename)
        directory.mkdir(parents=True, exist_ok=True)
        target = directory / name
        temporary: Path | None = None
        digest = hashlib.sha256()
        try:
            with tempfile.NamedTemporaryFile(dir=directory, delete=False) as output:
                temporary = Path(output.name)
                with source.open("rb") as content:
                    while chunk := content.read(1024 * 1024):
                        digest.update(chunk)
                        output.write(chunk)
                output.flush()
                os.fsync(output.fileno())
            os.link(temporary, target)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
        try:
            relative_key = target.relative_to(self.root).as_posix()
        except ValueError:
            relative_key = ""
        return {
            "name": name,
            "relative_key": relative_key,
            "sha256": digest.hexdigest(),
            "size": target.stat().st_size,
        }

    def write_bytes(self, directory: Path, filename: str, content: bytes) -> Record:
        name = self._safe_name(filename)
        directory.mkdir(parents=True, exist_ok=True)
        target = directory / name
        temporary: Path | None = None
        try:
            with tempfile.NamedTemporaryFile(dir=directory, delete=False) as output:
                temporary = Path(output.name)
                output.write(content)
                output.flush()
                os.fsync(output.fileno())
            os.link(temporary, target)
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)
        return {
            "name": name,
            "relative_key": target.relative_to(self.root).as_posix(),
            "sha256": hashlib.sha256(content).hexdigest(),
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

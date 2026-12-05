"""Component catalog, schemas and uploaded-source lifecycle."""

import base64
import fcntl
import hashlib
import os
import threading
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import cast

from batteryland.common.errors import DomainError
from batteryland.db.contracts import Record
from batteryland.experiments.training.provider import operations
from batteryland.experiments.training.provider.spec import (
    BATTERYLAND_COMPONENT_PATHS,
    CATALOG_SOURCE_FOLDERS,
    UPLOADED_SOURCE_ROOT,
)


class ComponentCatalog:
    """Caches the component listing and the constructor catalog per source state."""

    def __init__(
        self,
        *,
        runtime_root: Path,
        provider_commit: str,
        component_limit: int,
        control: Callable[..., object],
        identity: Callable[[], str],
        ensure_runtime: Callable[[], None],
        restart_validation: Callable[[], None],
        invalidate_config_schema: Callable[[], None],
    ) -> None:
        self.runtime = runtime_root
        self.provider_commit = provider_commit
        self.component_limit = component_limit
        self.control = control
        self.identity = identity
        self.ensure_runtime = ensure_runtime
        self.restart_validation = restart_validation
        self.invalidate_config_schema = invalidate_config_schema
        self._component_lock = threading.Lock()
        self._component_snapshot: tuple[str, list[Record]] | None = None
        self._catalog_lock = threading.Lock()
        self._catalog_snapshot: tuple[str, dict[tuple[str, str], Record]] | None = None

    def fingerprint(self) -> str:
        digest = hashlib.sha256()
        try:
            digest.update(self.provider_commit.encode() + b"\0")
            digest.update(os.fsencode(self.runtime) + b"\0")
            for folder in CATALOG_SOURCE_FOLDERS:
                for path in sorted((self.runtime / folder).rglob("*.py")):
                    digest.update(os.fsencode(path.relative_to(self.runtime)) + b"\0")
                    digest.update(hashlib.sha256(path.read_bytes()).digest())
        except OSError as exc:
            raise DomainError("provider_unavailable", "Component sources cannot be read") from exc
        return digest.hexdigest()

    @staticmethod
    def _catalog_index(value: object) -> dict[tuple[str, str], Record]:
        if not isinstance(value, dict) or not isinstance(value.get("scopes"), list):
            raise DomainError("provider_unavailable", "Provider catalog response is invalid")
        index: dict[tuple[str, str], Record] = {}
        for scope in value["scopes"]:
            if (
                not isinstance(scope, dict)
                or not isinstance(scope.get("scope"), str)
                or not isinstance(scope.get("types"), list)
            ):
                raise DomainError("provider_unavailable", "Provider catalog response is invalid")
            for schema in scope["types"]:
                if not isinstance(schema, dict) or not isinstance(schema.get("type"), str):
                    raise DomainError(
                        "provider_unavailable", "Provider catalog response is invalid"
                    )
                index[(scope["scope"].casefold(), schema["type"].casefold())] = cast(Record, schema)
        return index

    def _catalog(self) -> dict[tuple[str, str], Record]:
        self.ensure_runtime()
        self.identity()
        fingerprint = self.fingerprint()
        with self._component_lock:
            cached = self._catalog_snapshot
            if cached is not None and cached[0] == fingerprint:
                return deepcopy(cached[1])
        # Build single-flight without blocking static component listings or uploads.
        with self._catalog_lock:
            for _ in range(2):
                fingerprint = self.fingerprint()
                with self._component_lock:
                    cached = self._catalog_snapshot
                    if cached is not None and cached[0] == fingerprint:
                        return deepcopy(cached[1])
                index = self._catalog_index(self.control(operations.CATALOG, {}, verify=False))
                if self.fingerprint() != fingerprint:
                    continue
                with self._component_lock:
                    if self.fingerprint() != fingerprint:
                        continue
                    self._catalog_snapshot = (fingerprint, index)
                    return deepcopy(index)
        raise DomainError(
            "needs_reconciliation", "Component sources changed while catalog was built"
        )

    def tasks(self) -> list[Record]:
        catalog = self._catalog()
        return [
            deepcopy(value)
            for (scope, _type), value in sorted(catalog.items(), key=lambda item: item[0][1])
            if scope == "task"
        ]

    def components(self, scope: str | None = None) -> list[Record]:
        with self._component_lock:
            self.ensure_runtime()
            self.identity()
            fingerprint = self.fingerprint()
            if self._component_snapshot is None or self._component_snapshot[0] != fingerprint:
                values = cast(list[Record], self.control(operations.INSPECT, {}, verify=False))
                self._component_snapshot = (fingerprint, values)
            result = deepcopy(self._component_snapshot[1])
        return [
            item | {"provider_commit": self.provider_commit, "origin": self._origin(item)}
            for item in result
            if scope is None or item["scope"] == scope.lower()
        ]

    @staticmethod
    def _origin(value: Record) -> str:
        path = str(value.get("path", "")).replace("\\", "/").lstrip("./")
        if "uploaded" in Path(path).parts:
            return "uploaded"
        if path in BATTERYLAND_COMPONENT_PATHS:
            return "batteryland"
        return "provider"

    def update(self, scope: str, name: str, filename: str, content: bytes) -> Record:
        """Validate and atomically replace an uploaded component source."""
        with self._component_lock:
            result = cast(
                Record,
                self.control(
                    operations.UPDATE,
                    {
                        "scope": scope,
                        "type": name,
                        "filename": filename,
                        "content": base64.b64encode(content).decode(),
                        "limit": self.component_limit,
                    },
                ),
            )
            self._invalidate()
        self.restart_validation()
        return result

    def delete_uploaded(self, relative_path: str) -> None:
        """Remove an uploaded component source from the runtime."""
        self.ensure_runtime()
        self.identity()
        target = self._uploaded_source(relative_path)
        with self._component_lock:
            if target.exists() or target.is_symlink():
                lock_fd = os.open(
                    self.runtime / ".registry.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600
                )
                with os.fdopen(lock_fd, "rb") as lock:
                    fcntl.flock(lock, fcntl.LOCK_EX)
                    target.unlink(missing_ok=True)
            self._invalidate()
        self.restart_validation()

    def _invalidate(self) -> None:
        self._component_snapshot = None
        self._catalog_snapshot = None
        self.invalidate_config_schema()

    def _uploaded_source(self, relative_path: str) -> Path:
        relative = Path(relative_path)
        if relative.is_absolute() or ".." in relative.parts or relative.suffix != ".py":
            raise DomainError("invalid_input", "Uploaded component source path is not safe")
        target = self.runtime / relative
        if target.is_symlink():
            raise DomainError("conflict", "Uploaded component source is a symbolic link")
        root = (self.runtime / UPLOADED_SOURCE_ROOT).resolve()
        if not target.resolve().is_relative_to(root):
            raise DomainError("invalid_input", "Uploaded component source is not managed")
        return target

    def schema(self, scope: str, name: str) -> Record:
        value = self._catalog().get((scope.casefold(), name.casefold()))
        if value is None:
            raise DomainError("not_found", "Component not found")
        return value

    def upload(self, scope: str, filename: str, content: bytes) -> Record:
        with self._component_lock:
            result = cast(
                Record,
                self.control(
                    operations.UPLOAD,
                    {
                        "scope": scope,
                        "filename": filename,
                        "content": base64.b64encode(content).decode(),
                        "limit": self.component_limit,
                    },
                ),
            )
            self._invalidate()
        self.restart_validation()
        return result

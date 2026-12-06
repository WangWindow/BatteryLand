import hashlib
import threading
from copy import deepcopy
from pathlib import Path
from typing import BinaryIO

from batteryland.common.errors import DomainError
from batteryland.common.file_contracts import ArtifactFiles
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.provider.interface import TrainingProvider
from batteryland.provider.records import PROCESS_ORIGIN

TEXT_PREVIEW_LIMIT = 1024 * 1024
TEXT_PREVIEW_SUFFIXES = frozenset(
    {
        ".csv",
        ".ini",
        ".json",
        ".jsonl",
        ".log",
        ".md",
        ".py",
        ".sh",
        ".toml",
        ".tsv",
        ".txt",
        ".xml",
        ".yaml",
        ".yml",
    }
)


class ArtifactService:
    def __init__(
        self,
        units: UnitOfWorkFactory,
        provider: TrainingProvider,
        files: ArtifactFiles,
        checkpoint_limit: int,
        checkpoints: CheckpointService | None = None,
    ) -> None:
        self.units = units
        self.provider = provider
        self.files = files
        self.checkpoint_limit = checkpoint_limit
        self.checkpoint_service = checkpoints
        self._registry_lock = threading.RLock()
        self._component_cache: tuple[tuple[tuple[object, ...], ...], list[Record]] | None = None
        self._schema_cache: dict[tuple[str, str], tuple[tuple[object, ...], Record]] = {}

    @staticmethod
    def _component_signature(values: list[Record]) -> tuple[tuple[object, ...], ...]:
        return tuple(
            (
                value["provider_commit"],
                value["scope"],
                value["type"],
                value.get("source_hash"),
                value["origin"],
                value["path"],
            )
            for value in values
        )

    def components(self, scope: str | None = None) -> list[Record]:
        with self._registry_lock:
            values = self.provider.components()
            signature = self._component_signature(values)
            cached = self._component_cache
            if cached is None or cached[0] != signature:
                with self.units() as unit:
                    synced = unit.artifacts.sync_components(values)
                values = [self._component_for_editor(value) for value in synced]
                self._component_cache = (signature, values)
            else:
                values = cached[1]
            if scope is not None:
                wanted = scope.lower()
                values = [item for item in values if item["scope"] == wanted]
            return deepcopy(values)

    def schema(self, scope: str, name: str) -> Record:
        values = self.provider.components(scope)
        value = next((item for item in values if item["type"] == name.lower()), None)
        if value is None:
            raise DomainError("not_found", "Component not found")
        descriptor = self._schema_for_editor(scope, name, self.provider.schema(scope, name))
        identity = (
            value["provider_commit"],
            value["scope"],
            value["type"],
            value.get("source_hash"),
        )
        key = (value["scope"], value["type"])
        cached = self._schema_cache.get(key)
        if cached is None or cached[0] != identity or cached[1] != descriptor:
            with self._registry_lock, self.units() as unit:
                unit.artifacts.sync_components([value | {"schema": descriptor}])
            self._schema_cache[key] = (identity, descriptor)
        return deepcopy(descriptor)

    def _schema_for_editor(self, scope: str, name: str, schema: Record) -> Record:
        if (
            scope.casefold() != "datafactory"
            or name.casefold() not in self.provider.managed_split_factories()
        ):
            return schema

        parameters = schema.get("params")
        if not isinstance(parameters, list):
            return schema
        managed = [
            item
            for item in parameters
            if isinstance(item, dict) and item.get("name") == "split_file"
        ]
        if not managed:
            return schema

        result = dict(schema)
        result["params"] = [item for item in parameters if item not in managed]
        result["required"] = [item for item in schema.get("required", []) if item != "split_file"]
        defaults = schema.get("defaults")
        if isinstance(defaults, dict):
            result["defaults"] = {
                key: value for key, value in defaults.items() if key != "split_file"
            }
        injected = list(schema.get("injected_params", []))
        injected.extend(
            {"name": "split_file", "source": "BatteryLand execution"}
            for item in managed
            if not any(
                isinstance(existing, dict) and existing.get("name") == item["name"]
                for existing in injected
            )
        )
        result["injected_params"] = injected
        return result

    def _component_for_editor(self, value: Record) -> Record:
        schema = value.get("schema")
        if isinstance(schema, dict):
            return value | {
                "schema": self._schema_for_editor(value["scope"], value["type"], schema)
            }
        return value

    def upload_component(self, scope: str, filename: str, content: bytes) -> Record:
        with self._registry_lock:
            uploaded = self.provider.upload(scope, filename, content)
            names = {(item["scope"], item["type"]) for item in uploaded["components"]}
            all_components = self.components(scope)
        return {
            "activation": uploaded["activation"],
            "sha256": uploaded["sha256"],
            "components": [
                item for item in all_components if (item["scope"], item["type"]) in names
            ],
        }

    @staticmethod
    def public(value: Record) -> Record:
        """Describe an artifact without exposing its storage key.

        Args:
            value: Stored artifact record carrying ``relative_key``.

        Returns:
            The record without ``relative_key``, plus ``path``: the location relative
            to the owning experiment for execution artifacts, otherwise ``None``.
        """
        experiment_id = value.get("experiment_id")
        key = value.get("relative_key")
        path = None
        if isinstance(experiment_id, str) and experiment_id and isinstance(key, str):
            path = key.removeprefix(f"experiments/{experiment_id}/")
        return {item: content for item, content in value.items() if item != "relative_key"} | {
            "path": path
        }

    def upload_checkpoint(
        self, component_id: str, source_experiment_id: str | None, filename: str, stream: BinaryIO
    ) -> Record:
        with self.units() as unit:
            component = unit.artifacts.component(component_id)
            if component["scope"] != "model":
                raise DomainError("invalid_input", "Weights must reference a model component")
            if source_experiment_id:
                unit.experiments.get(source_experiment_id)
        value = self.files.save(stream, filename, self.checkpoint_limit)
        with self.units() as unit:
            value = unit.artifacts.add(
                value
                | {
                    "component_id": component_id,
                    "experiment_id": source_experiment_id,
                    "kind": "checkpoint",
                    "origin": "upload",
                }
            )
        return self.public(value)

    def register_run_checkpoint(self, experiment_id: str) -> Record | None:
        """Create or refresh the output bundle for a successful experiment."""
        if self.checkpoint_service is None:
            return None
        return self.checkpoint_service.register_run(experiment_id)

    def register_execution_artifact(self, experiment_id: str, source: Record) -> Record:
        kind = source.get("kind")
        if kind not in {"checkpoint", "config", "file", "status", "input_manifest"}:
            raise DomainError("invalid_input", "Unknown execution artifact kind")
        relative_key = source.get("relative_key")
        filename = source.get("name")
        expected_sha256 = source.get("sha256")
        if not isinstance(relative_key, str) or not isinstance(filename, str) or not filename:
            raise DomainError("invalid_input", "Execution artifact reference is invalid")
        if not isinstance(expected_sha256, str) or len(expected_sha256) != 64:
            raise DomainError("invalid_input", "Execution artifact checksum is unavailable")
        path = self.files.resolve(relative_key)
        if path.is_symlink() or not path.is_file():
            raise DomainError("not_found", "Execution artifact is unavailable")
        with path.open("rb") as content:
            actual_sha256 = hashlib.file_digest(content, "sha256").hexdigest()
        if actual_sha256 != expected_sha256:
            raise DomainError("conflict", "Execution artifact changed while being collected")
        with self.units() as unit:
            unit.experiments.get(experiment_id)
            stored = unit.artifacts.upsert(
                {
                    "experiment_id": experiment_id,
                    "component_id": None,
                    "origin": PROCESS_ORIGIN,
                    "kind": kind,
                    "name": filename,
                    "relative_key": relative_key,
                    "sha256": actual_sha256,
                    "size": path.stat().st_size,
                    "availability": "available",
                    "is_directory": False,
                }
            )
        return self.public(stored)

    def checkpoints(self, filters: Record, page: int, page_size: int) -> Record:
        with self.units() as unit:
            result = unit.artifacts.checkpoints(filters, page, page_size)
        result["items"] = [self.public(value) for value in result["items"]]
        return result

    def for_experiment(self, identity: str) -> list[Record]:
        with self.units() as unit:
            unit.experiments.get(identity)
            source_artifact_id = unit.results.get(identity)["source_artifact_id"]
            values = unit.artifacts.for_experiment(identity)
        values = [
            value
            for value in values
            if value["kind"] != "result" or value["id"] == source_artifact_id
        ]
        return [self.public(value) for value in values]

    def download(self, identity: str) -> tuple[Path, str]:
        with self.units() as unit:
            value = unit.artifacts.get(identity)
        if value["is_directory"]:
            raise DomainError(
                "invalid_input", "Select a registered file inside the artifact directory"
            )
        return self.files.resolve(value["relative_key"]), value["name"]

    def text_preview(self, identity: str) -> tuple[str, str]:
        path, name = self.download(identity)
        if Path(name).suffix.casefold() not in TEXT_PREVIEW_SUFFIXES:
            raise DomainError("invalid_input", "This artifact type does not support text preview")
        try:
            with path.open("rb") as source:
                content = source.read(TEXT_PREVIEW_LIMIT + 1)
        except OSError as exc:
            raise DomainError("not_found", "Artifact file is unavailable") from exc
        if len(content) > TEXT_PREVIEW_LIMIT:
            raise DomainError("invalid_input", "Text preview is limited to 1 MiB")
        try:
            text = content.decode("utf-8-sig")
        except UnicodeDecodeError as exc:
            raise DomainError("invalid_input", "Artifact is not valid UTF-8 text") from exc
        if "\x00" in text:
            raise DomainError("invalid_input", "Binary artifacts cannot be previewed as text")
        return name, text

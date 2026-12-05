"""Managed checkpoint bundles: registration, upload and execution binding."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, BinaryIO
from uuid import uuid4

from batteryland.common.errors import DomainError
from batteryland.common.storage import contained_path
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.experiments.checkpoints.files import (
    SCALER_ROLES,
    WEIGHT_SUFFIXES,
    CheckpointFiles,
    weights_name,
)
from batteryland.experiments.training.constants import task_type

SAFETENSORS_HEADER_LIMIT = 100 * 1024 * 1024


class CheckpointService:
    def __init__(
        self,
        units: UnitOfWorkFactory,
        root: Path,
        storage_root: Path,
        limit: int,
        provider: Any | None = None,
    ) -> None:
        self.units = units
        self.files = CheckpointFiles(root)
        self.storage_root = storage_root.resolve()
        self.limit = limit
        self.provider = provider

    @staticmethod
    def public(value: Record) -> Record:
        files = [
            {
                "role": item["role"],
                "name": item["name"],
                "sha256": item["sha256"],
                "size": item["size"],
            }
            for item in value["files"]
        ]
        weights = next((item for item in files if item["role"] == "weights"), None)
        return {
            "id": value["id"],
            "name": value["name"],
            "description": value["description"],
            "origin": value["origin"],
            "source_experiment_id": value["source_experiment_id"],
            "created_at": value["created_at"],
            "component": value["component"],
            "model": {"type": value["model_type"], "params": value["model_params"]},
            "files": files,
            "experiments": value["experiments"],
            "weights_sha256": weights["sha256"] if weights else None,
            "size": weights["size"] if weights else None,
        }

    def get(self, identity: str) -> Record:
        with self.units() as unit:
            value = unit.checkpoints.get(identity)
        return self.public(value)

    def list_bundles(self, filters: Record, page: int, page_size: int) -> Record:
        with self.units() as unit:
            result = unit.checkpoints.list_bundles(filters, page, page_size)
        return {**result, "items": [self.public(item) for item in result["items"]]}

    def update(self, identity: str, fields: Record) -> Record:
        if not fields:
            raise DomainError("invalid_input", "Provide a name or description to update")
        with self.units() as unit:
            value = unit.checkpoints.update_metadata(identity, fields)
        return self.public(value)

    def delete(self, identity: str) -> Record:
        with self.units() as unit:
            blockers = unit.checkpoints.blocking_experiments(identity)
            if blockers:
                names = ", ".join(item["name"] for item in blockers[:5])
                raise DomainError(
                    "resource_in_use",
                    f"A queued or running experiment still uses this checkpoint: {names}",
                    details={"experiments": blockers},
                )
            unit.checkpoints.delete(identity)
        self.files.remove(identity)
        return {"deleted": True}

    def download(self, identity: str, role: str) -> tuple[Path, str]:
        with self.units() as unit:
            value = unit.checkpoints.get(identity)
        item = next((file for file in value["files"] if file["role"] == role), None)
        if item is None:
            raise DomainError("not_found", "This checkpoint bundle has no such file")
        return self.files.resolve(item["relative_key"]), item["name"]

    def receipt_ref(self, identity: str | None, *, strict: bool = True) -> Record | None:
        """Describe the exact files a validation receipt signs for a bundle."""
        if identity is None:
            return None
        try:
            with self.units() as unit:
                value = unit.checkpoints.get(identity)
        except DomainError:
            if strict:
                raise
            return {
                "id": identity,
                "weights_sha256": None,
                "label_scaler_sha256": None,
                "life_class_scaler_sha256": None,
            }
        hashes = {item["role"]: item["sha256"] for item in value["files"]}
        return {
            "id": identity,
            "weights_sha256": hashes.get("weights"),
            "label_scaler_sha256": hashes.get("label_scaler"),
            "life_class_scaler_sha256": hashes.get("life_class_scaler"),
        }

    def missing_scalers(self, identity: str) -> list[str]:
        with self.units() as unit:
            value = unit.checkpoints.get(identity)
        present = {item["role"] for item in value["files"]}
        return [role for role in SCALER_ROLES if role not in present]

    def weights_path(self, identity: str) -> Path:
        with self.units() as unit:
            value = unit.checkpoints.get(identity)
        item = next((file for file in value["files"] if file["role"] == "weights"), None)
        if item is None:
            raise DomainError("conflict", "The checkpoint bundle has no weights file")
        return self.files.resolve(item["relative_key"])

    def upload(
        self,
        component_id: str,
        weights_filename: str,
        weights_stream: BinaryIO,
        *,
        name: str | None,
        description: str | None,
        scalers: dict[str, tuple[str, BinaryIO]],
        source_experiment_id: str | None,
    ) -> Record:
        with self.units() as unit:
            component = unit.artifacts.component(component_id)
            if component["scope"] != "model":
                raise DomainError("invalid_input", "Weights must reference a model component")
            if source_experiment_id:
                unit.experiments.get(source_experiment_id)
        identity = str(uuid4())
        directory = self.files.directory(identity)
        try:
            weights = self.files.save_stream(
                weights_stream, directory, weights_name(weights_filename), self.limit
            )
            self._validate_weights(self.files.resolve(weights["relative_key"]))
            with self.units() as unit:
                duplicate = unit.checkpoints.find_weights_duplicate(weights["sha256"], component_id)
            if duplicate is not None:
                raise DomainError(
                    "conflict",
                    f"These weights already belong to checkpoint {duplicate['name']!r}",
                    details={
                        "checkpoint_id": duplicate["id"],
                        "checkpoint_name": duplicate["name"],
                    },
                )
            files = [weights | {"role": "weights"}]
            for role in SCALER_ROLES:
                provided = scalers.get(role)
                if provided is not None:
                    filename, stream = provided
                    saved = self.files.save_stream(stream, directory, role, self.limit)
                    files.append(saved | {"role": role})
                elif source_experiment_id:
                    copied = self._copy_scaler(source_experiment_id, role, directory)
                    if copied is not None:
                        files.append(copied | {"role": role})
            resolved_name = (name or f"{component['type']} checkpoint").strip()[:200]
            if not resolved_name:
                resolved_name = f"{component['type']} checkpoint"
            reference = f"checkpoints/{identity}"
            with self.units() as unit:
                unit.checkpoints.add(
                    {
                        "id": identity,
                        "name": resolved_name,
                        "description": description or "",
                        "component_id": component_id,
                        "model_type": component["type"],
                        "model_params": None,
                        "origin": "upload",
                        "source_experiment_id": source_experiment_id,
                        "relative_key": reference,
                    },
                    files,
                )
                for item in files:
                    unit.artifacts.add(
                        {
                            "experiment_id": source_experiment_id,
                            "component_id": component_id,
                            "origin": "upload",
                            "kind": "checkpoint",
                            "name": item["name"],
                            "relative_key": item["relative_key"],
                            "sha256": item["sha256"],
                            "size": item["size"],
                            "availability": "available",
                            "is_directory": False,
                        }
                    )
                value = unit.checkpoints.get(identity)
        except BaseException:
            self.files.remove(identity)
            raise
        return self.public(value)

    def _validate_weights(self, path: Path) -> None:
        suffix = path.suffix.casefold()
        if suffix not in WEIGHT_SUFFIXES:
            raise DomainError("invalid_input", "Unsupported weights file type")
        if suffix == ".safetensors":
            size = path.stat().st_size
            if size < 8:
                raise DomainError("invalid_input", "Safetensors header is missing")
            with path.open("rb") as stream:
                header = stream.read(8)
                length = int.from_bytes(header, "little")
                if length < 2 or length > SAFETENSORS_HEADER_LIMIT or 8 + length > size:
                    raise DomainError("invalid_input", "Safetensors header is invalid")
                try:
                    payload = json.loads(stream.read(length))
                except (ValueError, UnicodeDecodeError) as exc:
                    raise DomainError("invalid_input", "Safetensors header is not JSON") from exc
            if not isinstance(payload, dict):
                raise DomainError("invalid_input", "Safetensors header is not a mapping")
            return
        if self.provider is None or not hasattr(self.provider, "inspect_checkpoint"):
            raise DomainError(
                "provider_unavailable",
                "PyTorch weights require the training environment for validation",
            )
        self.provider.inspect_checkpoint(path)

    def _copy_scaler(self, experiment_id: str, role: str, directory: Path) -> Record | None:
        with self.units() as unit:
            artifacts = unit.artifacts.for_experiment(experiment_id)
            bound = unit.checkpoints.bound_for_experiment(experiment_id)
        for artifact in artifacts:
            if (
                artifact.get("name") == role
                and artifact.get("origin") == "deeplatform_process"
                and artifact.get("availability") == "available"
            ):
                source = contained_path(self.storage_root, artifact["relative_key"])
                return self.files.copy_file(source, directory, role)
        if bound is not None:
            item = next(
                (file for file in bound["files"] if file["role"] == role),
                None,
            )
            if item is not None:
                source = self.files.resolve(item["relative_key"])
                return self.files.copy_file(source, directory, role)
        return None

    def materialize(self, identity: str, target: Path) -> Record:
        with self.units() as unit:
            value = unit.checkpoints.get(identity)
        target.mkdir(parents=True, exist_ok=True)
        materialized = []
        for item in value["files"]:
            source = self.files.resolve(item["relative_key"])
            if item["role"] == "weights" and item["name"] != "model.safetensors":
                if self.provider is None or not hasattr(self.provider, "write_pretrain"):
                    raise DomainError(
                        "unsupported_capability",
                        "PyTorch weights need the training environment to materialize",
                    )
                written = self.provider.write_pretrain(source, target / "model.safetensors")
                materialized.append(
                    {
                        "role": "weights",
                        "name": "model.safetensors",
                        "sha256": written["sha256"],
                        "size": written["size"],
                    }
                )
                continue
            output = target / item["name"]
            if output.exists() or output.is_symlink():
                output.unlink()
            copied = self.files.copy_file(source, target, item["name"])
            materialized.append(
                {
                    "role": item["role"],
                    "name": item["name"],
                    "sha256": copied["sha256"],
                    "size": copied["size"],
                }
            )
        return {
            "bundle_id": identity,
            "directory": str(target),
            "files": materialized,
        }

    def register_run(self, experiment_id: str) -> Record | None:
        """Create or refresh the output bundle for a successful experiment."""
        with self.units() as unit:
            experiment = unit.experiments.get(experiment_id)
            original = unit.validated_inputs.get(experiment_id)
            artifacts = unit.artifacts.for_experiment(experiment_id)
            existing = unit.checkpoints.for_experiment(experiment_id)
        files = self._run_checkpoint_files(artifacts)
        origin_note = None
        if files is None:
            if task_type(original["config"]) != "batterylifeevaluate":
                return None
            bound_id = original.get("checkpoint_id")
            if not bound_id:
                return None
            with self.units() as unit:
                bound = unit.checkpoints.get(bound_id)
            files = [
                {
                    "role": item["role"],
                    "name": item["name"],
                    "source": self.files.resolve(item["relative_key"]),
                    "sha256": item["sha256"],
                    "size": item["size"],
                }
                for item in bound["files"]
            ]
            origin_note = bound
        model = original["config"].get("model")
        model_spec = model if isinstance(model, dict) else {}
        model_type = model_spec.get("type") if isinstance(model_spec.get("type"), str) else None
        model_params = (
            model_spec.get("params") if isinstance(model_spec.get("params"), dict) else None
        )
        with self.units() as unit:
            component = unit.checkpoints.component_for_model(model_type) if model_type else None
        identity = existing["id"] if existing is not None else str(uuid4())
        directory = self.files.directory(identity)
        try:
            if directory.is_dir():
                self.files.remove(identity)
            directory.mkdir(parents=True)
            saved = []
            for item in files:
                output = directory / item["name"]
                if output.exists():
                    output.unlink()
                copied = self.files.copy_file(Path(item["source"]), directory, str(item["name"]))
                saved.append(copied | {"role": item["role"]})
            reference = f"checkpoints/{identity}"
            values = {
                "model_type": model_type,
                "model_params": model_params,
                "component_id": component["id"] if component else None,
            }
            with self.units() as unit:
                if existing is None:
                    value = unit.checkpoints.add(
                        {
                            "id": identity,
                            "name": f"{experiment['name']} checkpoint"[:200],
                            "description": (
                                f"Checkpoint produced by experiment {experiment['name']}"
                                if origin_note is None
                                else f"Evaluation of checkpoint {origin_note['name']}"
                            ),
                            "origin": "run",
                            "source_experiment_id": experiment_id,
                            "relative_key": reference,
                            **values,
                        },
                        saved,
                    )
                else:
                    value = unit.checkpoints.replace_files(identity, saved, values)
        except BaseException:
            if existing is None:
                self.files.remove(identity)
            raise
        return self.public(value)

    def _run_checkpoint_files(self, artifacts: list[Record]) -> list[Record] | None:
        candidates = [
            item
            for item in artifacts
            if item.get("kind") == "checkpoint"
            and item.get("origin") == "deeplatform_process"
            and item.get("availability") == "available"
            and Path(str(item.get("name"))).suffix.casefold() in WEIGHT_SUFFIXES
        ]
        if not candidates:
            return None
        for preferred in ("model.safetensors", "model.pth", "model.pt"):
            match = next((item for item in candidates if item.get("name") == preferred), None)
            if match is not None:
                break
        else:
            match = candidates[0]
        parent = str(Path(match["relative_key"]).parent)
        selected = [match]
        for role in SCALER_ROLES:
            scaler = next(
                (
                    item
                    for item in artifacts
                    if item.get("kind") == "checkpoint"
                    and item.get("origin") == "deeplatform_process"
                    and item.get("name") == role
                    and str(Path(item["relative_key"]).parent) == parent
                ),
                None,
            )
            if scaler is not None:
                selected.append(scaler)
        for item in selected:
            item["role"] = "weights" if item is match else str(item["name"])
            item["source"] = contained_path(self.storage_root, item["relative_key"])
        return selected

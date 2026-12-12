"""Managed checkpoint bundles: registration, upload and execution binding."""

from __future__ import annotations

import json
from pathlib import Path, PurePosixPath
from typing import BinaryIO
from uuid import uuid4

from batteryland.audit.record import OperationLogEntry, record_operation
from batteryland.common.errors import DomainError
from batteryland.common.storage import contained_path
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.experiments.checkpoints.files import (
    SCALER_ROLES,
    WEIGHT_SUFFIXES,
    CheckpointFiles,
    weights_name,
)
from batteryland.providers.interface import TrainingProvider
from batteryland.providers.records import is_process_origin

SAFETENSORS_HEADER_LIMIT = 100 * 1024 * 1024


class CheckpointService:
    def __init__(
        self,
        units: UnitOfWorkFactory,
        root: Path,
        storage_root: Path,
        limit: int,
        provider: TrainingProvider | None = None,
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
            record_operation(
                unit,
                OperationLogEntry(
                    category="checkpoint",
                    action="编辑权重",
                    target_kind="checkpoint",
                    target_id=identity,
                    target_name=value["name"],
                    summary=f"编辑权重「{value['name']}」",
                    detail={"fields": sorted(fields)},
                ),
            )
        return self.public(value)

    def delete(self, identity: str) -> Record:
        with self.units() as unit:
            value = unit.checkpoints.get(identity)
            blockers = unit.checkpoints.blocking_experiments(identity)
            if blockers:
                names = ", ".join(item["name"] for item in blockers[:5])
                raise DomainError(
                    "resource_in_use",
                    f"A queued or running experiment still uses this checkpoint: {names}",
                    details={"experiments": blockers},
                )
            unit.checkpoints.delete(identity)
            record_operation(
                unit,
                OperationLogEntry(
                    category="checkpoint",
                    action="删除权重",
                    target_kind="checkpoint",
                    target_id=identity,
                    target_name=value["name"],
                    summary=f"删除权重「{value['name']}」",
                    detail={"file_count": len(value["files"])},
                ),
            )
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
            resolved_name = (name or f"{component['type']} 权重").strip()[:200]
            if not resolved_name:
                resolved_name = f"{component['type']} 权重"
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
                            # Artifact downloads resolve keys against the data
                            # directory, while bundle files are stored relative to
                            # the checkpoints root.
                            "relative_key": f"checkpoints/{item['relative_key']}",
                            "sha256": item["sha256"],
                            "size": item["size"],
                            "availability": "available",
                            "is_directory": False,
                        }
                    )
                record_operation(
                    unit,
                    OperationLogEntry(
                        category="checkpoint",
                        action="上传权重",
                        target_kind="checkpoint",
                        target_id=identity,
                        target_name=resolved_name,
                        summary=f"上传权重「{resolved_name}」",
                        detail={
                            "model_type": component["type"],
                            "source_experiment_id": source_experiment_id,
                            "roles": [item["role"] for item in files],
                        },
                    ),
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
                and is_process_origin(artifact.get("origin"))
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
        """Create or refresh the output bundles for a successful training run.

        An ordinary run produces one checkpoint directory and therefore one
        bundle.  A federated run writes both the best and the last global model,
        so each directory becomes its own bundle with a distinct Chinese name.
        The representative return value for a federated run is the last round.
        """
        with self.units() as unit:
            experiment = unit.experiments.get(experiment_id)
            original = unit.validated_inputs.get(experiment_id)
            task = self.provider.task_for(original["config"]) if self.provider else None
            if task is not None and task.evaluation_only:
                # Evaluation reads its bound bundle and produces no new weights.
                return None
            federated = task is not None and task.kind == "federated"
            artifacts = unit.artifacts.for_experiment(experiment_id)
            existing = (
                unit.checkpoints.run_bundles(experiment_id)
                if federated
                else ([found] if (found := unit.checkpoints.for_experiment(experiment_id)) else [])
            )
        if federated:
            groups = self._run_checkpoint_groups(artifacts)
        else:
            files = self._run_checkpoint_files(artifacts)
            groups = [("", files)] if files is not None else []
        if not groups:
            return None
        model = original["config"].get("model")
        model_spec = model if isinstance(model, dict) else {}
        model_type = model_spec.get("type") if isinstance(model_spec.get("type"), str) else None
        model_params = (
            model_spec.get("params") if isinstance(model_spec.get("params"), dict) else None
        )
        with self.units() as unit:
            component = unit.checkpoints.component_for_model(model_type) if model_type else None
        by_name = {bundle["name"]: bundle for bundle in existing}
        values = {
            "model_type": model_type,
            "model_params": model_params,
            "component_id": component["id"] if component else None,
        }
        results: list[Record] = []
        last_bundle: Record | None = None
        for suffix, files in groups:
            if files is None:
                continue
            if federated:
                label = {"best": "最佳轮次", "last": "最后一轮"}.get(suffix, suffix or "训练")
                name = f"{experiment['name']} 的{label}权重"[:200]
                description = f"来自实验「{experiment['name']}」的{label}权重产出"
            else:
                name = f"{experiment['name']} 的权重"[:200]
                description = f"来自实验「{experiment['name']}」的权重产出"
            current = by_name.get(name)
            if not federated and existing:
                current = existing[0]
            identity = current["id"] if current is not None else str(uuid4())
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
                    copied = self.files.copy_file(
                        Path(item["source"]), directory, str(item["name"])
                    )
                    saved.append(copied | {"role": item["role"]})
                reference = f"checkpoints/{identity}"
                with self.units() as unit:
                    if current is None:
                        value = unit.checkpoints.add(
                            {
                                "id": identity,
                                "name": name,
                                "description": description,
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
                if current is None:
                    self.files.remove(identity)
                raise
            public = self.public(value)
            results.append(public)
            if federated and suffix == "last":
                last_bundle = public
        return last_bundle or (results[0] if results else None)

    @staticmethod
    def _weight_candidates(artifacts: list[Record]) -> list[Record]:
        return [
            item
            for item in artifacts
            if item.get("kind") == "checkpoint"
            and is_process_origin(item.get("origin"))
            and item.get("availability") == "available"
            and Path(str(item.get("name"))).suffix.casefold() in WEIGHT_SUFFIXES
        ]

    def _select_checkpoint_group(
        self, artifacts: list[Record], candidates: list[Record]
    ) -> list[Record]:
        for preferred in ("model.safetensors", "model.pth", "model.pt"):
            match = next((item for item in candidates if item.get("name") == preferred), None)
            if match is not None:
                break
        else:
            match = candidates[0]
        parent = str(PurePosixPath(match["relative_key"]).parent)
        selected = [match]
        for role in SCALER_ROLES:
            scaler = next(
                (
                    item
                    for item in artifacts
                    if item.get("kind") == "checkpoint"
                    and is_process_origin(item.get("origin"))
                    and item.get("name") == role
                    and str(PurePosixPath(item["relative_key"]).parent) == parent
                ),
                None,
            )
            if scaler is not None:
                selected.append(scaler)
        for item in selected:
            item["role"] = "weights" if item is match else str(item["name"])
            item["source"] = contained_path(self.storage_root, item["relative_key"])
        return selected

    def _run_checkpoint_files(self, artifacts: list[Record]) -> list[Record] | None:
        candidates = self._weight_candidates(artifacts)
        if not candidates:
            return None
        return self._select_checkpoint_group(artifacts, candidates)

    def _run_checkpoint_groups(self, artifacts: list[Record]) -> list[tuple[str, list[Record]]]:
        """One selected checkpoint file set per run-produced weights directory."""
        groups: dict[str, list[Record]] = {}
        for item in self._weight_candidates(artifacts):
            parent = str(PurePosixPath(item["relative_key"]).parent)
            groups.setdefault(parent, []).append(item)
        result = []
        for parent in sorted(groups):
            suffix = PurePosixPath(parent).name
            result.append((suffix, self._select_checkpoint_group(artifacts, groups[parent])))
        return result

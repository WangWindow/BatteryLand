"""Resolve BatteryLife architectures or saved weights and cache their embeddings."""

import hashlib
import json
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import pandas as pd

from batteryland.app.config import Settings
from batteryland.common import feature_cache
from batteryland.common.errors import DomainError
from batteryland.common.storage import ManagedArtifacts, contained_path
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.providers.features import ModelFeatures
from batteryland.storage.roots import StorageRoots

from . import cache, data

_WEIGHT_SUFFIXES = {".pt", ".pth", ".bin", ".safetensors"}


class ModelFeatureExtractor:
    def __init__(
        self, settings: Settings, units: UnitOfWorkFactory, features: ModelFeatures
    ) -> None:
        self.settings = settings
        self.units = units
        self.features = features
        self.artifacts = ManagedArtifacts(settings.data_dir)
        self.roots = StorageRoots(settings.data_dir)

    def resolve(self, selection: Record) -> Record:
        if "model_type" in selection:
            seed = selection.get("initialization_seed", 42)
            if type(seed) is not int or not 0 <= seed <= 99999:
                raise DomainError("invalid_input", "初始化种子必须是 0 到 99999 的整数")
            return self._specification(
                selection["model_type"], dict(selection["parameters"]), selection
            ) | {
                "experiment_name": None,
                "checkpoint_name": "随机初始化",
            }
        with self.units() as unit:
            experiment = unit.experiments.get(selection["experiment_id"])
            value = unit.validated_inputs.get(selection["experiment_id"])
            checkpoint = unit.artifacts.get(selection["checkpoint_id"])
        if experiment["state"] != "succeeded":
            raise DomainError("invalid_input", "模型特征分析需要选择已完成实验")
        if (
            checkpoint["experiment_id"] != experiment["id"]
            or checkpoint["kind"] != "checkpoint"
            or checkpoint["is_directory"]
            or checkpoint["availability"] != "available"
        ):
            raise DomainError("invalid_input", "所选权重必须是该实验中可用的完整权重文件")
        if Path(checkpoint["name"]).suffix.casefold() not in _WEIGHT_SUFFIXES:
            raise DomainError(
                "unsupported_capability", "请选择完整的 .pt、.pth、.bin 或 .safetensors 模型权重"
            )
        config = value["config"]
        model = config.get("model", {})
        params = model.get("params", {})
        params = params.get("configs", params)
        parameters = dict(config.get("datafactory", {}).get("params", {})) | dict(params)
        path = self.artifacts.resolve(checkpoint["relative_key"])
        if any(path.parent.glob("*.index.json")) and "-of-" in path.stem:
            raise DomainError(
                "unsupported_capability", "此文件为分片权重，请使用合并后的完整模型权重"
            )
        try:
            with path.open("rb") as stream:
                weight_hash = hashlib.file_digest(stream, "sha256").hexdigest()
        except OSError as exc:
            raise DomainError("storage_corrupt", "登记的权重文件无法读取，请检查实验产物") from exc
        if checkpoint["sha256"] != weight_hash:
            raise DomainError("storage_corrupt", "权重文件与登记摘要不一致")
        return self._specification(
            str(model.get("type", "")), parameters, selection, weight_hash
        ) | {
            "checkpoint_path": str(path),
            "experiment_name": experiment["name"],
            "checkpoint_name": checkpoint["name"],
        }

    def _root(self) -> Path:
        # The in-project provider is also the source used to train saved experiments.
        root = self.settings.batterylife_root or self.settings.provider_root
        return self.features.source(root).root

    @staticmethod
    def _source_digest(provider_digest: str) -> str:
        """Fold core analysis/cache code into the provider's source digest."""
        digest = hashlib.sha256(provider_digest.encode())
        for source in (
            Path(__file__).resolve(),
            Path(cache.__file__).resolve(),
            Path(feature_cache.__file__).resolve(),
        ):
            digest.update(source.name.encode() + b"\0" + source.read_bytes())
        return digest.hexdigest()

    def _specification(
        self, model_type: str, parameters: Record, selection: Record, weight_hash: str | None = None
    ) -> Record:
        if selection.get("layer", "embedding") != "embedding":
            raise DomainError("invalid_input", "当前支持模型原生 embedding 特征层")
        source = self.features.source(self._root())
        specification = self.features.specification(
            source,
            model_type,
            parameters,
            fill_defaults="model_type" in selection,
        )
        identity = {
            "model_type": specification.model_type,
            "model_module": specification.model_module,
            "parameters": specification.parameters,
            "weight_sha256": weight_hash,
            "source_sha256": self._source_digest(specification.source_sha256),
            "layer": "embedding",
            "weight_source": "checkpoint" if weight_hash else "random",
            "initialization_seed": None
            if weight_hash
            else selection.get("initialization_seed", 42),
        }
        cache_key = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()
        return identity | {
            "root": str(source.root),
            "loader_path": str(source.loader),
            "cache_key": cache_key,
        }

    def architectures(self) -> list[Record]:
        return self.features.architectures(self.features.source(self._root()))

    def models(self) -> list[Record]:
        with self.units() as unit:
            experiments = unit.experiments.list_experiments({"state": "succeeded"}, 1, 200)["items"]
            candidates = []
            for item in experiments:
                try:
                    config = unit.validated_inputs.get(item["id"])["config"]
                    item = item | {
                        "model_type": config.get("model", {}).get("type", item.get("model_type"))
                    }
                except DomainError:
                    pass
                artifacts = unit.artifacts.for_experiment(item["id"])
                for checkpoint in self._discover_checkpoints(item["id"], artifacts):
                    artifacts.append(unit.artifacts.upsert(checkpoint))
                candidates.append((item, artifacts))
        options = []
        for experiment, artifacts in candidates:
            weights = [
                item
                for item in artifacts
                if item["kind"] == "checkpoint"
                and not item["is_directory"]
                and item["availability"] == "available"
                and Path(item["name"]).suffix.casefold() in _WEIGHT_SUFFIXES
            ]
            checkpoints = []
            model_type = experiment.get("model_type") or ""
            for weight in weights:
                reason = None
                try:
                    specification = self.resolve(
                        {"experiment_id": experiment["id"], "checkpoint_id": weight["id"]}
                    )
                    model_type = specification["model_type"]
                except DomainError as exc:
                    reason = exc.message
                checkpoints.append(
                    {
                        "id": weight["id"],
                        "name": weight["name"],
                        "supported": reason is None,
                        "reason": reason,
                        **self._checkpoint_location(experiment["id"], weight["relative_key"]),
                    }
                )
            options.append(
                {
                    "experiment_id": experiment["id"],
                    "name": experiment["name"],
                    "model_type": model_type,
                    "checkpoints": checkpoints,
                }
            )
        return options

    def _discover_checkpoints(self, experiment_id: str, registered: list[Record]) -> list[Record]:
        """Recover unregistered weights only from this experiment's run checkpoint folders."""
        storage = self.settings.data_dir.resolve()
        if self.roots.experiments.is_symlink():
            return []
        directory = self.roots.experiment(experiment_id)
        runs = self.roots.runs(experiment_id)
        if runs.is_symlink() or not runs.is_dir():
            return []
        known = {item["relative_key"].replace("\\", "/") for item in registered}
        discovered = []
        for run in sorted(runs.iterdir(), reverse=True):
            checkpoint_dir = run / "checkpoint"
            if run.is_symlink() or checkpoint_dir.is_symlink() or not checkpoint_dir.is_dir():
                continue
            for path in sorted(checkpoint_dir.rglob("*")):
                if (
                    not path.is_file()
                    or path.suffix.casefold() not in _WEIGHT_SUFFIXES
                    or any(
                        parent.is_symlink() for parent in (path, *path.parents) if parent != storage
                    )
                    or not path.resolve().is_relative_to(directory)
                ):
                    continue
                key = path.relative_to(storage).as_posix()
                if key in known:
                    continue
                with path.open("rb") as stream:
                    checksum = hashlib.file_digest(stream, "sha256").hexdigest()
                discovered.append(
                    {
                        "id": str(
                            uuid5(NAMESPACE_URL, f"batteryland:checkpoint:{experiment_id}:{key}")
                        ),
                        "experiment_id": experiment_id,
                        "component_id": None,
                        "origin": "execution",
                        "kind": "checkpoint",
                        "name": path.name,
                        "relative_key": key,
                        "sha256": checksum,
                        "size": path.stat().st_size,
                        "availability": "available",
                        "is_directory": False,
                    }
                )
        return discovered

    def _checkpoint_location(self, experiment_id: str, key: str) -> Record:
        key = key.replace("\\", "/")
        parts = Path(key).parts
        run_id = (
            parts[3]
            if len(parts) >= 6
            and parts[:3] == ("experiments", experiment_id, "runs")
            and parts[4] == "checkpoint"
            else None
        )
        # Keep the recorded location visible even if the weight file is currently missing.
        path = contained_path(self.settings.data_dir, key)
        project = Path(__file__).resolve().parents[4]
        relative = path.relative_to(project) if path.is_relative_to(project) else path
        return {"run_id": run_id, "relative_key": key, "relative_path": relative.as_posix()}

    def cache_dir(self, specification: Record) -> Path:
        return self.roots.domain_shift_model_feature(specification["cache_key"])

    def build(
        self,
        specification: Record,
        datasets: dict[str, list[Path]],
        selected: list[str],
        stride: int,
        batch_size: int,
        device: str,
        progress,
    ) -> Record:
        cache_dir = self.cache_dir(specification)
        files = [
            {
                "dataset": name,
                "path": str(path),
                "output": str(data.cache_file(cache_dir, name, path, stride)),
            }
            for name in selected
            for path in datasets.get(name, [])
            if not data.cache_usable(data.cache_file(cache_dir, name, path, stride))
        ]
        if not files:
            return {"built": 0, "failed": [], "total": 0}
        request = specification | {
            "files": files,
            "stride": stride,
            "batch_size": batch_size,
            "device": device,
        }
        return self.features.run(request, progress)

    def load(
        self,
        specification: Record,
        datasets: dict[str, list[Path]],
        selected: list[str],
        stride: int,
    ) -> pd.DataFrame:
        return data.load_features(datasets, selected, stride, self.cache_dir(specification))

"""Preflight materialised inputs, prepare one experiment and control its process."""

import hashlib
import json
import re
import shutil
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import cast

import yaml

from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.datasets.descriptor import DatasetDescriptors
from batteryland.db.contracts import Record
from batteryland.experiments.scheduler.processes import ProcessSupervisor
from batteryland.experiments.training.constants import requires_checkpoint
from batteryland.experiments.training.materializer import publish_file
from batteryland.experiments.training.paths import experiment_directory, storage_key
from batteryland.experiments.training.provider import operations, policy
from batteryland.experiments.training.provider.spec import WORKSPACE_DATA_FOLDERS
from batteryland.experiments.training.runtime import TrainingRuntime


class ExecutionCoordinator:
    """Everything that happens after a validated input is committed to a run."""

    def __init__(
        self,
        settings: Settings,
        *,
        storage_root: Path,
        experiment_root: Path,
        runtime_root: Path,
        provider_commit: str,
        worker: TrainingRuntime,
        supervisor: ProcessSupervisor,
        control: Callable[..., object],
        identity: Callable[[], str],
        ensure_runtime: Callable[[], None],
        components: Callable[[], list[Record]],
        environment: Callable[[], dict[str, str]],
    ) -> None:
        self.settings = settings
        self.storage_root = storage_root
        self.experiment_root = experiment_root
        self.runtime = runtime_root
        self.provider_commit = provider_commit
        self.descriptors = DatasetDescriptors(settings.source_roots)
        self.worker = worker
        self.supervisor = supervisor
        self.control = control
        self.identity = identity
        self.ensure_runtime = ensure_runtime
        self.components = components
        self.environment = environment

    def preflight(
        self,
        config: Record,
        resources: Record,
        *,
        expected_split_path: Path | None = None,
        expected_experiment_id: str | None = None,
    ) -> None:
        mate = config.get("mate")
        device = mate.get("device") if isinstance(mate, dict) else None
        if not isinstance(device, str) or not re.fullmatch(r"cpu|cuda:\d+", device):
            raise DomainError("unsupported_device", "An explicit cpu or cuda:N device is required")
        if resources.get("kind", "train") != "train":
            raise DomainError(
                "unsupported_capability",
                "Dedicated evaluation and transfer tasks are not yet declared by this provider",
            )
        self._preflight_checkpoint(config, resources, expected_experiment_id)

        factory = policy.battery_factory(config)
        selected = resources.get("splits", {}).get("split")
        if factory is None:
            if not selected:
                return
            reference = selected.get("provider_split")
            if not isinstance(reference, dict) or not policy.is_builtin_split(
                self.runtime, reference
            ):
                raise DomainError(
                    "unsupported_capability",
                    "Custom BatteryLife splits require BatteryLandBatteryLifeDatasetFactory",
                )
            return
        if not selected:
            raise DomainError(
                "integration_precondition_failed",
                "Register and bind a dataset split before execution",
            )
        reference = selected.get("provider_split")
        if not isinstance(reference, dict):
            raise DomainError("invalid_input", "Split resource has no provider split")

        decision = policy.evaluate(
            config,
            reference,
            policy.SplitFacts(
                builtin=policy.is_builtin_split(self.runtime, reference),
                managed_split_path=expected_split_path,
            ),
        )
        if not decision.supported:
            raise decision.rejection()
        if decision.platform_managed_split and expected_split_path is not None:
            self._verify_managed_split(
                config, reference, expected_split_path, expected_experiment_id
            )

        self._verify_data_pool(selected, expected_experiment_id)
        self._verify_members(selected)

    def _preflight_checkpoint(
        self, config: Record, resources: Record, expected_experiment_id: str | None
    ) -> None:
        checkpoint = resources.get("checkpoint")
        if not requires_checkpoint(config):
            if checkpoint is not None:
                raise DomainError(
                    "integration_precondition_failed",
                    "A checkpoint was staged for a task that does not read one",
                )
            return
        if not isinstance(checkpoint, dict) or not isinstance(checkpoint.get("bundle_id"), str):
            raise DomainError(
                "integration_precondition_failed", "Checkpoint inputs were not materialized"
            )
        if expected_experiment_id is None:
            raise DomainError(
                "integration_precondition_failed", "Checkpoint inputs have no experiment"
            )
        expected = (
            experiment_directory(self.experiment_root, expected_experiment_id)
            / "inputs"
            / "pretrain"
        )
        declared = config.get("mate", {}).get("pretrain_path")
        if declared != str(expected) or expected.is_symlink() or not expected.is_dir():
            raise DomainError(
                "integration_precondition_failed",
                "Execution config does not reference its managed checkpoint directory",
            )
        files = checkpoint.get("files")
        if not isinstance(files, list) or not files:
            raise DomainError(
                "integration_precondition_failed", "Checkpoint file identities are missing"
            )
        roles = set()
        for item in files:
            if not isinstance(item, dict):
                raise DomainError(
                    "integration_precondition_failed", "Checkpoint file identities are invalid"
                )
            role, name, checksum, size = (
                item.get("role"),
                item.get("name"),
                item.get("sha256"),
                item.get("size"),
            )
            if (
                not isinstance(role, str)
                or not isinstance(name, str)
                or Path(name).name != name
                or not isinstance(checksum, str)
                or type(size) is not int
                or size < 0
            ):
                raise DomainError(
                    "integration_precondition_failed", "Checkpoint file identities are invalid"
                )
            path = expected / name
            if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
                raise DomainError(
                    "integration_precondition_failed", "A staged checkpoint file is missing"
                )
            with path.open("rb") as content:
                if hashlib.file_digest(content, "sha256").hexdigest() != checksum:
                    raise DomainError(
                        "integration_precondition_failed",
                        "A staged checkpoint file differs from its identity",
                    )
            roles.add(role)
        if "weights" not in roles or not (expected / "model.safetensors").is_file():
            raise DomainError(
                "integration_precondition_failed", "Checkpoint weights are not usable by the task"
            )

    def _verify_managed_split(
        self,
        config: Record,
        reference: Record,
        expected_split_path: Path,
        expected_experiment_id: str | None,
    ) -> None:
        factory = policy.battery_factory(config)
        parameters = factory.get("params", {}) if factory is not None else {}
        split_file = parameters.get("split_file") if isinstance(parameters, dict) else None
        expected = expected_split_path
        managed_experiment = (
            experiment_directory(self.experiment_root, expected_experiment_id)
            if expected_experiment_id
            else None
        )
        if (
            split_file != str(expected)
            or expected.is_symlink()
            or managed_experiment is None
            or expected != managed_experiment / "inputs" / "split.json"
            or not expected.resolve().is_relative_to(managed_experiment)
        ):
            raise DomainError(
                "integration_precondition_failed",
                "Execution config does not reference its managed split file",
            )
        try:
            readable = (
                expected.is_file()
                and not (expected.stat().st_mode & 0o222)
                and json.loads(expected.read_text(encoding="utf-8")) == reference
            )
        except OSError, ValueError:
            readable = False
        if not readable:
            raise DomainError(
                "integration_precondition_failed",
                "Managed split file is missing, writable or differs from the validated split",
            )

    def _verify_data_pool(self, selected: Record, expected_experiment_id: str | None) -> None:
        expected_pool = (
            experiment_directory(self.experiment_root, expected_experiment_id) / "data-pool"
            if expected_experiment_id
            else None
        )
        try:
            data_pool = Path(selected["data_pool"]).resolve(strict=True)
        except (KeyError, OSError, TypeError) as exc:
            raise DomainError(
                "integration_precondition_failed",
                "The per-experiment training data pool is unavailable",
            ) from exc
        if (
            expected_pool is None
            or data_pool != expected_pool
            or Path(selected["data_pool"]).is_symlink()
            or not data_pool.is_dir()
        ):
            raise DomainError(
                "integration_precondition_failed", "Training data pool is outside its managed root"
            )

    def _verify_members(self, selected: Record) -> None:
        members = selected.get("batteries")
        if not isinstance(members, list) or not members:
            raise DomainError("integration_precondition_failed", "Training split has no file map")
        seen_names: set[str] = set()
        for member in members:
            name = member.get("file_name")
            source_path = member.get("source_path")
            if not isinstance(name, str) or name in seen_names or not isinstance(source_path, str):
                raise DomainError(
                    "integration_precondition_failed", "Training split file map is invalid"
                )
            seen_names.add(name)
            link = Path(selected["data_pool"]) / name
            try:
                target = link.resolve(strict=True)
                expected_source = Path(source_path).resolve(strict=True)
            except OSError as exc:
                raise DomainError(
                    "integration_precondition_failed", "A staged battery file is missing"
                ) from exc
            if not link.is_symlink() or target != expected_source or not target.is_file():
                raise DomainError(
                    "integration_precondition_failed",
                    "A staged battery file differs from its source",
                )

    def _materialize_xq_raw(self, experiment_root: Path, selected: Record) -> Path:
        """Stage the selected split as the two-level pool BatteryLifeXQDateset globs."""
        raw_root = experiment_root / "workspace" / "xq-raw"
        cells = raw_root / "cells"
        cells.mkdir(parents=True, exist_ok=True)
        if raw_root.is_symlink() or cells.is_symlink():
            raise DomainError(
                "integration_precondition_failed", "BatteryLifeXQDateset raw pool is unsafe"
            )
        members = selected.get("batteries")
        if not isinstance(members, list) or not members:
            raise DomainError("integration_precondition_failed", "Training split has no file map")
        for member in members:
            name = member.get("file_name")
            source_path = member.get("source_path")
            if (
                not isinstance(name, str)
                or Path(name).name != name
                or not isinstance(source_path, str)
            ):
                raise DomainError(
                    "integration_precondition_failed", "Training split file map is invalid"
                )
            try:
                source = Path(source_path).resolve(strict=True)
            except OSError as exc:
                raise DomainError(
                    "integration_precondition_failed", "A staged battery file is missing"
                ) from exc
            link = cells / name
            if link.is_symlink():
                if link.resolve() != source:
                    raise DomainError(
                        "integration_precondition_failed",
                        "A staged BatteryLifeXQDateset file differs from its source",
                    )
            elif link.exists():
                raise DomainError(
                    "integration_precondition_failed",
                    "BatteryLifeXQDateset raw pool member is unsafe",
                )
            else:
                link.symlink_to(source)
        return raw_root

    def _stage_workspace_metadata(self, workspace: Path, selected: Record) -> None:
        """Copy label metadata a data factory reads from its workspace.

        The split's own root decides: a root with a descriptor stages the
        descriptor's directories instead of the provider checkout's.  Roots
        without one keep the provider files; a split spanning roots merges the
        sources in alias order.
        """
        aliases = selected.get("source_roots")
        roots = (
            [alias for alias in aliases if isinstance(alias, str)]
            if isinstance(aliases, list)
            else []
        )
        for folder in WORKSPACE_DATA_FOLDERS:
            target_folder = workspace / folder
            target_folder.mkdir(parents=True, exist_ok=True)
            for source in self._metadata_directories(folder, roots):
                for path in source.glob("*.json"):
                    target = target_folder / path.name
                    if not target.exists():
                        shutil.copyfile(path, target)

    def _metadata_directories(self, folder: str, aliases: list[str]) -> list[Path]:
        directories: list[Path] = []
        missing = False
        for alias in aliases:
            descriptor = self.descriptors.for_root(alias)
            directory = (
                descriptor.labels_dir if folder == "Life labels" else descriptor.seen_unseen_dir
            )
            if directory is None:
                missing = True
            else:
                directories.append(directory)
        provider_folder = self.runtime / "datasets/batteryLife" / folder
        if not directories:
            return [provider_folder]
        if missing:
            directories.append(provider_folder)
        return directories

    def prepare(self, materialized: Record) -> Record:
        self.ensure_runtime()
        snapshot = materialized["snapshot"]
        if self.identity() != snapshot["provider_commit"]:
            raise DomainError(
                "integration_precondition_failed", "Provider changed after submission"
            )
        split_info = materialized.get("splits", {}).get("split")
        selected_factory = policy.battery_factory(snapshot["native_config"])
        managed_split = (
            selected_factory is not None
            and str(selected_factory.get("type", "")).casefold() in policy.MANAGED_SPLIT_FACTORIES
        )
        if managed_split and not split_info:
            raise DomainError(
                "integration_precondition_failed", "BatteryLand training split was not materialized"
            )
        self.preflight(
            snapshot["native_config"],
            snapshot["resources"],
            expected_split_path=Path(split_info["path"]) if managed_split else None,
            expected_experiment_id=materialized["experiment_id"],
        )
        current = {(item["scope"], item["type"]): item["source_hash"] for item in self.components()}
        for item in snapshot["components"]:
            if current.get((item["scope"], item["type"])) != item["source_hash"]:
                raise DomainError(
                    "integration_precondition_failed", "Component source changed after submission"
                )
        config = deepcopy(snapshot["native_config"])
        config["mate"]["experiment"] = materialized["experiment_id"]
        experiment_root = experiment_directory(self.experiment_root, materialized["experiment_id"])
        config["mate"]["experiment_root"] = str(experiment_root / "runs")
        resources = snapshot.get("resources")
        checkpoint_info = resources.get("checkpoint") if isinstance(resources, dict) else None
        splits = resources.get("splits") if isinstance(resources, dict) else None
        selected: Record = splits.get("split", {}) if isinstance(splits, dict) else {}
        if not isinstance(selected, dict):
            selected = {}
        xq_raw_root: Path | None = None
        factories = config.get("datafactory", [])
        for factory in factories if isinstance(factories, list) else [factories]:
            if not isinstance(factory, dict) or str(factory.get("type", "")).casefold() not in {
                policy.BUILTIN_BATTERY_FACTORY,
                policy.CUSTOM_BATTERY_FACTORY,
                policy.XQ_BATTERY_FACTORY,
            }:
                continue
            workspace = experiment_root / "workspace"
            self._stage_workspace_metadata(workspace, selected)
            parameters = factory.setdefault("params", {})
            parameters["root_path"] = str(workspace)
            if str(factory.get("type", "")).casefold() == policy.XQ_BATTERY_FACTORY:
                cache = (self.settings.data_dir / "cache" / "xq").resolve()
                cache.mkdir(parents=True, exist_ok=True)
                parameters["cache_dir"] = str(cache)
                xq_raw_root = self._materialize_xq_raw(experiment_root, selected)
        path = Path(materialized["config_path"]).with_name("provider-input.yaml")
        publish_file(path, yaml.safe_dump(config, allow_unicode=True, sort_keys=False).encode())
        prepared = cast(
            Record,
            self.control(
                operations.PREPARE,
                {
                    "config_path": str(path),
                    "experiment_id": materialized["experiment_id"],
                },
            ),
        )
        directory = Path(prepared["directory"]).resolve()
        if not directory.is_relative_to(experiment_root):
            raise DomainError(
                "needs_reconciliation", "Provider output directory is outside the managed root"
            )
        source_aliases = selected.get("source_roots")
        if not isinstance(source_aliases, list) or not source_aliases:
            raise DomainError(
                "integration_precondition_failed", "Training split has no configured data source"
            )
        allowed_source_roots = []
        for alias in source_aliases:
            root = self.settings.source_roots.get(alias) if isinstance(alias, str) else None
            if root is None:
                raise DomainError(
                    "integration_precondition_failed", "Training split source is not configured"
                )
            allowed_source_roots.append(str(root.resolve()))
        return prepared | {
            "intent_id": materialized["intent_id"],
            "input_manifest_sha256": materialized["input_manifest_sha256"],
            "provider_config_sha256": prepared["config_sha256"],
            "directory_ref": storage_key(self.storage_root, directory),
            "requested_device": config["mate"]["device"],
            "provider_commit": self.provider_commit,
            "data_source_root": selected["data_pool"],
            "allowed_source_roots": allowed_source_roots,
            "xq_raw_root": str(xq_raw_root) if xq_raw_root is not None else None,
            "checkpoint": checkpoint_info,
        }

    def spawn(self, prepared: Record) -> Record:
        if self.identity() != prepared["provider_commit"]:
            raise DomainError(
                "integration_precondition_failed", "Provider changed after preparation"
            )
        if prepared.get("runtime") != self.worker.identity():
            raise DomainError(
                "integration_precondition_failed",
                "Training environment changed after preparation",
            )
        directory = Path(prepared["directory"])
        environment = self.worker.environment(self.environment())
        environment.pop("BATTERYLAND_ALLOWED_SOURCE_ROOTS", None)
        if prepared.get("data_source_root"):
            environment["BATTERYLAND_DATA_ROOT"] = prepared["data_source_root"]
            allowed_source_roots = prepared.get("allowed_source_roots")
            if not isinstance(allowed_source_roots, list) or not all(
                isinstance(root, str) for root in allowed_source_roots
            ):
                raise DomainError(
                    "integration_precondition_failed", "Training data source allowlist is invalid"
                )
            environment["BATTERYLAND_ALLOWED_SOURCE_ROOTS"] = json.dumps(allowed_source_roots)
        if prepared.get("xq_raw_root"):
            xq_root = Path(str(prepared["xq_raw_root"])).resolve()
            if (
                not xq_root.is_relative_to(self.experiment_root)
                or xq_root.is_symlink()
                or not xq_root.is_dir()
            ):
                raise DomainError(
                    "integration_precondition_failed",
                    "BatteryLifeXQDateset raw pool is outside its managed root",
                )
            environment["BATTERYLAND_XQ_RAW_ROOT"] = str(xq_root)
        receipt = self.supervisor.start(
            [
                str(self.worker.python),
                "-u",
                str(self.settings.provider_root.resolve() / "main.py"),
                "--experiment-dir",
                str(directory),
            ],
            directory,
            prepared["experiment_id"],
            cwd=self.runtime,
            environment=environment,
        )
        return receipt | {
            "intent_id": prepared["intent_id"],
            "input_manifest_sha256": prepared["input_manifest_sha256"],
            "provider_config_sha256": prepared["provider_config_sha256"],
            "directory_ref": prepared["directory_ref"],
            "requested_device": prepared["requested_device"],
            "effective_device": None,
            "provider_commit": self.provider_commit,
            "runtime": prepared["runtime"],
            "checkpoint": prepared.get("checkpoint"),
        }

    def observe(self, receipt: Record) -> Record:
        return self.supervisor.observe(receipt)

    def signal(self, receipt: Record, stage: str) -> Record:
        return self.supervisor.signal(receipt, stage)

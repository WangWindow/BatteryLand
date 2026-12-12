"""Preflight materialised inputs, prepare one experiment and control its process."""

import hashlib
import json
import os
import re
import shutil
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import cast

import yaml

from batteryland.common.atomic import publish_file
from batteryland.common.errors import DomainError
from batteryland.common.processes import ProcessSupervisor
from batteryland.common.storage import storage_key
from batteryland.config import Settings
from batteryland.db.contracts import Record
from batteryland.experiments.training.runtime import TrainingRuntime
from batteryland.provider.data_formats import ProviderDataFormats
from batteryland.providers.deeplatform.constants import requires_checkpoint
from batteryland.providers.deeplatform.federated.config import TASK_TYPE
from batteryland.providers.deeplatform.federated.registry import is_federated_config
from batteryland.providers.deeplatform.provider import operations, policy
from batteryland.providers.deeplatform.provider.spec import WORKSPACE_DATA_FOLDERS
from batteryland.providers.deeplatform.provider.workspace import (
    ensure_workspace,
    metadata_directories,
    verify_workspace,
)
from batteryland.storage.roots import StorageRoots

_ROOM_MODE = "BATTERYLAND_FEDERATED_ROOM_MODE"
_ROOM_SERVER_URL = "BATTERYLAND_FEDERATED_SERVER_URL"
_ROOM_OPERATOR_TOKEN = "BATTERYLAND_FEDERATED_OPERATOR_TOKEN"
_ROOM_JOIN_SECRET = "BATTERYLAND_FEDERATED_JOIN_SECRET"


def _room_setting(environment: dict[str, str], name: str) -> str:
    """Read one room-mode setting without letting an empty value mask the host's."""
    value = environment.get(name)
    if isinstance(value, str) and value.strip():
        return value.strip()
    return os.environ.get(name, "").strip()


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
        data_formats: ProviderDataFormats,
    ) -> None:
        self.settings = settings
        self.data_formats = data_formats
        self.storage_root = storage_root
        self.roots = StorageRoots(storage_root, experiment_root)
        self.experiment_root = experiment_root
        self.runtime = runtime_root
        self.provider_commit = provider_commit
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
                    "Custom BatteryLife splits require a BatteryLife data factory",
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
        federated = is_federated_config(config)
        if not requires_checkpoint(config):
            if checkpoint is None:
                return
            if not federated:
                raise DomainError(
                    "integration_precondition_failed",
                    "A checkpoint was staged for a task that does not read one",
                )
        if not isinstance(checkpoint, dict) or not isinstance(checkpoint.get("bundle_id"), str):
            raise DomainError(
                "integration_precondition_failed", "Checkpoint inputs were not materialized"
            )
        if expected_experiment_id is None:
            raise DomainError(
                "integration_precondition_failed", "Checkpoint inputs have no experiment"
            )
        expected = self.roots.pretrain(expected_experiment_id)
        declared = config.get("mate", {}).get("pretrain_path")
        if requires_checkpoint(config) and declared != str(expected):
            raise DomainError(
                "integration_precondition_failed",
                "Execution config does not reference its managed checkpoint directory",
            )
        if expected.is_symlink() or not expected.is_dir():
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
            self.roots.experiment(expected_experiment_id) if expected_experiment_id else None
        )
        managed_split = (
            self.roots.input_file(expected_experiment_id, "split.json")
            if expected_experiment_id
            else None
        )
        if (
            split_file != str(expected)
            or expected.is_symlink()
            or managed_experiment is None
            or expected != managed_split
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

    def _provider_data_root(self) -> Path:
        return self.runtime / "datasets/batteryLife"

    def _verify_data_pool(self, selected: Record, expected_experiment_id: str | None) -> None:
        shared = selected.get("workspace")
        if shared is not None:
            root_value = selected.get("workspace_root")
            fingerprint = selected.get("workspace_fingerprint")
            if (
                not isinstance(shared, str)
                or not isinstance(root_value, str)
                or not isinstance(fingerprint, str)
            ):
                raise DomainError(
                    "integration_precondition_failed", "Shared workspace identity is missing"
                )
            root = Path(root_value).resolve()
            workspace = Path(shared)
            expected = (root / fingerprint).resolve()
            if (
                workspace != expected
                or workspace.is_symlink()
                or not workspace.is_dir()
                or workspace.parent != root
            ):
                raise DomainError(
                    "integration_precondition_failed",
                    "Shared data workspace is outside its managed root",
                )
            verify_workspace(workspace, selected, self._provider_data_root())
            return
        # Experiments prepared before shared workspaces keep their own pool.
        expected_pool = (
            self.roots.data_pool(expected_experiment_id) if expected_experiment_id else None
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
        shared = selected.get("workspace")
        pool = (
            Path(shared) / "data"
            if isinstance(shared, str)
            else Path(str(selected.get("data_pool")))
        )
        if pool.is_symlink():
            raise DomainError("integration_precondition_failed", "Training data pool is unsafe")
        seen_names: set[str] = set()
        for member in members:
            name = member.get("file_name")
            source_path = member.get("source_path")
            if not isinstance(name, str) or name in seen_names or not isinstance(source_path, str):
                raise DomainError(
                    "integration_precondition_failed", "Training split file map is invalid"
                )
            seen_names.add(name)
            link = pool / name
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

    def _materialize_xq_raw(self, identity: str, selected: Record) -> Path:
        """Stage the selected split as the two-level pool BatteryLifeXQDateset globs."""
        raw_root = self.roots.experiment_workspace(identity) / "xq-raw"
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
        """Legacy per-experiment workspace: copy label metadata beside the links.

        New managed splits get the same layout once in a shared workspace; this
        path remains for runs prepared before shared workspaces existed.
        """
        aliases = selected.get("source_roots")
        roots = (
            [alias for alias in aliases if isinstance(alias, str)]
            if isinstance(aliases, list)
            else []
        )
        metadata = selected.get("metadata")
        for folder in WORKSPACE_DATA_FOLDERS:
            target_folder = workspace / folder
            target_folder.mkdir(parents=True, exist_ok=True)
            for source in metadata_directories(folder, roots, metadata, self._provider_data_root()):
                for path in source.glob("*.json"):
                    target = target_folder / path.name
                    if not target.exists():
                        shutil.copyfile(path, target)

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
        resources = snapshot.get("resources")
        splits = resources.get("splits") if isinstance(resources, dict) else None
        selected: Record = splits.get("split", {}) if isinstance(splits, dict) else {}
        if not isinstance(selected, dict):
            selected = {}
        shared_workspace = selected.get("workspace") if managed_split else None
        workspace: Path | None = None
        if isinstance(shared_workspace, str):
            # Create/verify the shared workspace before preflight so the preflight
            # checks the exact directory and link pool the factory will read.
            workspace = ensure_workspace(
                Path(selected["workspace_root"]),
                Path(shared_workspace),
                selected,
                self._provider_data_root(),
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
        experiment_root = self.roots.experiment(materialized["experiment_id"])
        config["mate"]["experiment_root"] = str(self.roots.runs(materialized["experiment_id"]))
        checkpoint_info = resources.get("checkpoint") if isinstance(resources, dict) else None
        federated = is_federated_config(config)
        federated_info = resources.get("federated") if isinstance(resources, dict) else None
        federated_parameters: Record | None = None
        if federated:
            if not isinstance(federated_info, dict):
                raise DomainError(
                    "integration_precondition_failed",
                    "Federated split inputs were not materialized",
                )
            federated_parameters = self._federated_parameters(config)
            # The framework builds the one-cycle scheduler with mate.epochs; a
            # federated run needs exactly one local epoch set per round, so the
            # platform owns this value instead of asking the user to keep two
            # numbers equal.
            config["mate"]["epochs"] = federated_parameters["local_epochs"]
            config["task"]["type"] = TASK_TYPE
        xq_raw_root: Path | None = None
        factories = config.get("datafactory", [])
        for factory in factories if isinstance(factories, list) else [factories]:
            if (
                not isinstance(factory, dict)
                or str(factory.get("type", "")).casefold() not in policy.MANAGED_SPLIT_FACTORIES
            ):
                continue
            if isinstance(shared_workspace, str):
                assert workspace is not None
            else:
                workspace = self.roots.experiment_workspace(materialized["experiment_id"])
                self._stage_workspace_metadata(workspace, selected)
            parameters = factory.setdefault("params", {})
            parameters["root_path"] = str(workspace)
            if str(factory.get("type", "")).casefold() == policy.XQ_BATTERY_FACTORY:
                cache = self.roots.provider_cache("xq").resolve()
                cache.mkdir(parents=True, exist_ok=True)
                parameters["cache_dir"] = str(cache)
                if isinstance(shared_workspace, str):
                    # The shared ``data/`` pool already has the two-level shape
                    # BatteryLifeXQDateset globs, so it is the raw root too.
                    assert workspace is not None
                    xq_raw_root = workspace
                else:
                    xq_raw_root = self._materialize_xq_raw(materialized["experiment_id"], selected)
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
        if federated:
            assert federated_parameters is not None and isinstance(federated_info, dict)
            self._write_federated_inputs(
                directory,
                federated_info,
                federated_parameters,
                checkpoint_info,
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
            "workspace": str(workspace) if workspace is not None and shared_workspace else None,
            "data_source_root": (
                str(workspace)
                if workspace is not None and shared_workspace
                else selected["data_pool"]
            ),
            "allowed_source_roots": allowed_source_roots,
            "xq_raw_root": str(xq_raw_root) if xq_raw_root is not None else None,
            "checkpoint": checkpoint_info,
            "federated": federated,
        }

    @staticmethod
    def _federated_parameters(config: Record) -> Record:
        task = config.get("task")
        params = task.get("params") if isinstance(task, dict) else None
        if not isinstance(params, dict):
            raise DomainError("invalid_input", "Federated training requires task.params")
        strategy = params.get("strategy")
        if (
            not isinstance(strategy, dict)
            or not isinstance(strategy.get("name"), str)
            or not strategy["name"].strip()
            or not isinstance(strategy.get("parameters", {}), dict)
        ):
            raise DomainError("invalid_input", "Federated strategy parameters are invalid")
        rounds = params.get("rounds")
        local_epochs = params.get("local_epochs")
        if type(rounds) is not int or rounds <= 0:
            raise DomainError("invalid_input", "Federated rounds must be a positive integer")
        if type(local_epochs) is not int or local_epochs <= 0:
            raise DomainError("invalid_input", "Federated local_epochs must be a positive integer")
        return {
            "strategy": {
                "name": strategy["name"],
                "parameters": strategy.get("parameters", {}),
            },
            "rounds": rounds,
            "local_epochs": local_epochs,
        }

    def _split_document(self, document: Record) -> bytes:
        content = json.dumps(document, ensure_ascii=False, allow_nan=False).encode()
        manifest = self.data_formats.read_split(content)
        return json.dumps(manifest.document(), ensure_ascii=False, allow_nan=False).encode()

    def _write_federated_inputs(
        self,
        directory: Path,
        info: Record,
        parameters: Record,
        checkpoint_info: Record | None,
    ) -> None:
        """Write the client/shared split documents and ``federated.json`` v1."""
        payload = info.get("payload")
        clients = info.get("clients")
        if (
            not isinstance(payload, dict)
            or not isinstance(clients, list)
            or not clients
            or not isinstance(payload.get("val"), list)
            or not isinstance(payload.get("test"), list)
        ):
            raise DomainError(
                "integration_precondition_failed", "Federated split payload is invalid"
            )
        folder = directory / "federated"
        folder.mkdir(parents=True, exist_ok=True)
        if folder.is_symlink():
            raise DomainError("integration_precondition_failed", "Federated split folder is unsafe")
        dataset = payload.get("dataset")
        if not isinstance(dataset, str) or not dataset:
            raise DomainError(
                "integration_precondition_failed", "Federated split dataset is invalid"
            )
        val = payload["val"]
        test = payload["test"]
        clients_config = []
        for index, client in enumerate(clients, start=1):
            if not isinstance(client, dict) or not isinstance(client.get("name"), str):
                raise DomainError("integration_precondition_failed", "Federated client is invalid")
            document = {
                "dataset": dataset,
                "train": client.get("files"),
                "val": val,
                "test": test,
            }
            path = folder / f"client-{index:04d}.json"
            publish_file(path, self._split_document(document))
            clients_config.append({"name": client["name"], "split_file": str(path)})
        val_path = folder / "val.json"
        publish_file(
            val_path,
            self._split_document({"dataset": dataset, "train": [], "val": val, "test": []}),
        )
        test_path = folder / "test.json"
        publish_file(
            test_path,
            self._split_document({"dataset": dataset, "train": [], "val": [], "test": test}),
        )
        initial_weights: str | None = None
        if checkpoint_info is not None:
            files = checkpoint_info.get("files")
            weights = (
                next(
                    (
                        item
                        for item in files
                        if isinstance(item, dict) and item.get("role") == "weights"
                    ),
                    None,
                )
                if isinstance(files, list)
                else None
            )
            if weights is None or not isinstance(weights.get("name"), str):
                raise DomainError(
                    "integration_precondition_failed",
                    "The bound checkpoint has no weights file",
                )
            target = (Path(str(checkpoint_info["directory"])) / weights["name"]).resolve()
            if target.is_symlink() or not target.is_file():
                raise DomainError(
                    "integration_precondition_failed",
                    "The bound checkpoint weights are unavailable",
                )
            initial_weights = str(target)
        document = {
            "version": 1,
            "strategy": parameters["strategy"],
            "rounds": parameters["rounds"],
            "local_epochs": parameters["local_epochs"],
            "clients": clients_config,
            "val": str(val_path),
            "test": str(test_path),
            "initial_weights": initial_weights,
            "selection": {
                "stage": "validation",
                "metric": "mape",
                "direction": "lowest",
            },
        }
        publish_file(
            directory / "federated.json",
            json.dumps(document, ensure_ascii=False, allow_nan=False, indent=2).encode() + b"\n",
        )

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
        server_url = _room_setting(environment, _ROOM_SERVER_URL)
        operator_token = _room_setting(environment, _ROOM_OPERATOR_TOKEN)
        # The training interpreter merges the API's environment, so the room
        # credentials are still present here.  Never hand them to an ordinary
        # training process; room mode below adds back only what the controller
        # explicitly needs.
        for name in (_ROOM_SERVER_URL, _ROOM_OPERATOR_TOKEN, _ROOM_JOIN_SECRET):
            environment.pop(name, None)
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
            workspace_root = self.roots.workspaces.resolve()
            if (
                not (
                    xq_root.is_relative_to(self.experiment_root)
                    or xq_root.is_relative_to(workspace_root)
                )
                or xq_root.is_symlink()
                or not xq_root.is_dir()
            ):
                raise DomainError(
                    "integration_precondition_failed",
                    "BatteryLifeXQDateset raw pool is outside its managed root",
                )
            environment["BATTERYLAND_XQ_RAW_ROOT"] = str(xq_root)
        if prepared.get("federated"):
            room_mode = os.environ.get(_ROOM_MODE) == "1"
            if room_mode:
                missing = [
                    name
                    for name, value in (
                        (_ROOM_SERVER_URL, server_url),
                        (_ROOM_OPERATOR_TOKEN, operator_token),
                    )
                    if not value
                ]
                if missing:
                    raise DomainError(
                        "provider_unavailable",
                        "Federated room mode requires non-empty " + ", ".join(missing),
                    )
                # The controller reads both values from its environment; the
                # token must never appear in argv.
                environment[_ROOM_SERVER_URL] = server_url
                environment[_ROOM_OPERATOR_TOKEN] = operator_token
                entrypoint = "room_controller.py"
            else:
                entrypoint = "runner.py"
            command = [
                str(self.worker.python),
                "-u",
                str(Path(__file__).resolve().parents[1] / "federated" / entrypoint),
                "--experiment-dir",
                str(directory),
                "--provider-root",
                str(self.settings.provider_root.resolve()),
                "--runtime-root",
                str(self.runtime),
            ]
        else:
            command = [
                str(self.worker.python),
                "-u",
                str(self.settings.provider_root.resolve() / "main.py"),
                "--experiment-dir",
                str(directory),
            ]
        receipt = self.supervisor.start(
            command,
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
            "workspace": prepared.get("workspace"),
            "data_source_root": prepared.get("data_source_root"),
            "xq_raw_root": prepared.get("xq_raw_root"),
            "checkpoint": prepared.get("checkpoint"),
        }

    def observe(self, receipt: Record) -> Record:
        return self.supervisor.observe(receipt)

    def signal(self, receipt: Record, stage: str) -> Record:
        return self.supervisor.signal(receipt, stage)

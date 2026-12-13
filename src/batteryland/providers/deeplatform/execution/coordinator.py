"""Preflight materialised inputs, prepare one experiment and control its process."""

import json
from collections.abc import Callable, Mapping
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import cast

import yaml

from batteryland.app.config import Settings
from batteryland.common.atomic import publish_file
from batteryland.common.environment import (
    FEDERATED_CREDENTIAL_VARIABLES,
    FEDERATED_OPERATOR_TOKEN_ENV,
    FEDERATED_SERVER_URL_ENV,
)
from batteryland.common.errors import DomainError
from batteryland.common.processes import ProcessSupervisor
from batteryland.common.storage import storage_key
from batteryland.common.training_runtime import TrainingRuntime
from batteryland.common.types import Record
from batteryland.providers.deeplatform import operations
from batteryland.providers.deeplatform.execution.federated_inputs import (
    federated_settings,
    write_room_plan,
)
from batteryland.providers.deeplatform.execution.preflight import (
    PreflightContext,
    verify_preflight,
)
from batteryland.providers.deeplatform.federated.config import TASK_TYPE
from batteryland.providers.deeplatform.federated.registry import is_federated_config
from batteryland.providers.deeplatform.runtime.workspace import (
    ensure_workspace,
    stage_experiment_workspace,
    stage_workspace_labels,
)
from batteryland.providers.deeplatform.validation import policy
from batteryland.providers.federated import FederatedServer
from batteryland.storage.roots import StorageRoots


def _pinned_device(device: object, environ: Mapping[str, str]) -> str | None:
    """Return the CUDA_VISIBLE_DEVICES value that confines a child to one GPU.

    The provider's accelerator ignores ``mate.device`` and uses the first GPU it
    can see, so a run scheduled on another GPU would train on GPU 0. The
    platform's ``cuda:N`` is the N-th entry of its own CUDA_VISIBLE_DEVICES when
    that is set, and the physical GPU N otherwise.
    """
    if not isinstance(device, str):
        return None
    name, separator, digits = device.partition(":")
    if name != "cuda" or not separator or not digits.isdigit():
        return None
    index = int(digits)
    visible = environ.get("CUDA_VISIBLE_DEVICES")
    if visible is None:
        return str(index)
    tokens = [token.strip() for token in visible.split(",") if token.strip()]
    if index >= len(tokens):
        raise DomainError(
            "integration_precondition_failed",
            "The resolved CUDA device is not visible to the platform",
        )
    return tokens[index]


_SERVER_NOT_RUNNING_MESSAGE = "联邦服务端未启动：请先到 联邦学习 → 服务端 启动服务端"


@dataclass(frozen=True, slots=True)
class _StagedData:
    """The data root one run reads plus the environment that points at it."""

    selected: Record
    workspace: Path | None
    shared: bool
    data_source_root: str | None
    xq_raw_root: Path | None


def _required_directory(value: object, label: str) -> Path:
    if not isinstance(value, str) or not value.strip():
        raise DomainError(
            "integration_precondition_failed", f"Federated client {label} directory is missing"
        )
    path = Path(value).expanduser()
    if not path.is_absolute() or path.is_symlink() or not path.is_dir():
        raise DomainError(
            "integration_precondition_failed", f"Federated client {label} directory is unsafe"
        )
    return path


def _read_room_config(directory: Path) -> Record:
    path = directory / "config.yaml"
    if path.is_symlink() or not path.is_file():
        raise DomainError(
            "integration_precondition_failed", "The federated room config.yaml is unavailable"
        )
    try:
        value = yaml.safe_load(path.read_text(encoding="utf-8"))
    except OSError, yaml.YAMLError:
        raise DomainError(
            "integration_precondition_failed", "The federated room config.yaml cannot be read"
        ) from None
    if not isinstance(value, dict):
        raise DomainError(
            "integration_precondition_failed", "The federated room config.yaml must be an object"
        )
    return cast(Record, value)


def _client_factory(config: Record) -> Record:
    raw = config.get("datafactory")
    if isinstance(raw, list):
        if len(raw) != 1:
            raise DomainError(
                "invalid_input", "A federated client requires exactly one data factory"
            )
        raw = raw[0]
    if not isinstance(raw, dict) or not isinstance(raw.get("type"), str):
        raise DomainError("invalid_input", "A federated client requires a data factory")
    parameters = raw.get("params")
    if parameters is None:
        parameters = {}
    if not isinstance(parameters, dict):
        raise DomainError("invalid_input", "Federated client data factory params must be an object")
    raw["params"] = parameters
    return cast(Record, raw)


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
        federated_server: Callable[[], FederatedServer | None] | None = None,
    ) -> None:
        self.settings = settings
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
        self.federated_server: Callable[[], FederatedServer | None] = federated_server or (
            lambda: None
        )

    def preflight(
        self,
        config: Record,
        resources: Record,
        *,
        expected_split_path: Path | None = None,
        expected_experiment_id: str | None = None,
        federated_client: bool = False,
    ) -> None:
        verify_preflight(
            PreflightContext(
                roots=self.roots,
                runtime=self.runtime,
                provider_data_root=self._provider_data_root(),
                expected_split_path=expected_split_path,
                expected_experiment_id=expected_experiment_id,
                federated_client=federated_client,
            ),
            config,
            resources,
        )

    def _provider_data_root(self) -> Path:
        return self.runtime / "datasets/batteryLife"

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
        stage_workspace_labels(workspace, selected, self._provider_data_root())

    def _verify_components(self, snapshot: Record) -> None:
        current = {(item["scope"], item["type"]): item["source_hash"] for item in self.components()}
        for item in snapshot["components"]:
            if current.get((item["scope"], item["type"])) != item["source_hash"]:
                raise DomainError(
                    "integration_precondition_failed", "Component source changed after submission"
                )

    def _prepare_federated(
        self,
        materialized: Record,
        config: Record,
        resources: Record,
        checkpoint_info: Record | None,
    ) -> Record:
        """Prepare a room directory without staging any data.

        The room holds no dataset: every client chooses its own when it joins.
        """
        settings = federated_settings(resources.get("federated"))
        config["mate"]["experiment"] = materialized["experiment_id"]
        config["mate"]["experiment_root"] = str(self.roots.runs(materialized["experiment_id"]))
        # The framework builds the one-cycle scheduler with mate.epochs; a
        # federated client runs exactly the declared local epochs per round, so
        # the platform owns this value instead of asking the user to keep two
        # numbers equal.
        config["mate"]["epochs"] = settings["local_epochs"]
        config["task"] = {"type": TASK_TYPE}
        self._verify_components(materialized["snapshot"])
        self.preflight(
            config,
            resources,
            expected_experiment_id=materialized["experiment_id"],
        )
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
        if not directory.is_relative_to(self.experiment_root):
            raise DomainError(
                "needs_reconciliation", "Provider output directory is outside the managed root"
            )
        write_room_plan(directory, settings, checkpoint_info)
        return prepared | {
            "intent_id": materialized["intent_id"],
            "input_manifest_sha256": materialized["input_manifest_sha256"],
            "provider_config_sha256": prepared["config_sha256"],
            "directory_ref": storage_key(self.storage_root, directory),
            "requested_device": config["mate"]["device"],
            "provider_commit": self.provider_commit,
            "checkpoint": checkpoint_info,
            "federated": True,
        }

    def prepare(self, materialized: Record) -> Record:
        self.ensure_runtime()
        snapshot = materialized["snapshot"]
        if self.identity() != snapshot["provider_commit"]:
            raise DomainError(
                "integration_precondition_failed", "Provider changed after submission"
            )
        resources = snapshot.get("resources")
        resources = resources if isinstance(resources, dict) else {}
        checkpoint_info = resources.get("checkpoint")
        config = deepcopy(snapshot["native_config"])
        if is_federated_config(config):
            return self._prepare_federated(materialized, config, resources, checkpoint_info)
        split_info = materialized.get("splits", {}).get("split")
        managed_split = self._managed_split(config)
        if managed_split and not split_info:
            raise DomainError(
                "integration_precondition_failed", "BatteryLand training split was not materialized"
            )
        staged = self._stage_data(
            config=config,
            resources=resources,
            experiment_id=materialized["experiment_id"],
            expected_split_path=Path(split_info["path"]) if managed_split else None,
        )
        self._verify_components(snapshot)
        config["mate"]["experiment"] = materialized["experiment_id"]
        config["mate"]["experiment_root"] = str(self.roots.runs(materialized["experiment_id"]))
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
        if not directory.is_relative_to(self.experiment_root):
            raise DomainError(
                "needs_reconciliation", "Provider output directory is outside the managed root"
            )
        return prepared | {
            "intent_id": materialized["intent_id"],
            "input_manifest_sha256": materialized["input_manifest_sha256"],
            "provider_config_sha256": prepared["config_sha256"],
            "directory_ref": storage_key(self.storage_root, directory),
            "requested_device": config["mate"]["device"],
            "provider_commit": self.provider_commit,
            "workspace": str(staged.workspace) if staged.shared and staged.workspace else None,
            "data_source_root": staged.data_source_root,
            "allowed_source_roots": self._allowed_source_roots(staged.selected),
            "xq_raw_root": str(staged.xq_raw_root) if staged.xq_raw_root is not None else None,
            "checkpoint": checkpoint_info,
            "federated": False,
        }

    def _managed_split(self, config: Record) -> bool:
        factory = policy.battery_factory(config)
        return (
            factory is not None
            and str(factory.get("type", "")).casefold() in policy.MANAGED_SPLIT_FACTORIES
        )

    def _stage_data(
        self,
        *,
        config: Record,
        resources: Record,
        experiment_id: str,
        expected_split_path: Path | None,
        federated_client: bool = False,
    ) -> _StagedData:
        """Stage one run's data root, then verify it with the ordinary preflight.

        Ordinary runs and federated clients both call this one function so the
        workspace/data-pool choice, source allowlist and XQ raw root cannot drift.
        """
        managed_split = self._managed_split(config)
        splits = resources.get("splits")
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
        elif managed_split:
            # Experiments materialised before shared workspaces keep their own
            # workspace; stage the member links and labels before preflight so the
            # factory's ``root_path/data`` exists and is what preflight verifies.
            workspace = stage_experiment_workspace(
                self.roots.experiment_workspace(experiment_id),
                selected,
                self._provider_data_root(),
            )
        self.preflight(
            config,
            resources,
            expected_split_path=expected_split_path,
            expected_experiment_id=experiment_id,
            federated_client=federated_client,
        )
        xq_raw_root: Path | None = None
        factories = config.get("datafactory", [])
        for factory in factories if isinstance(factories, list) else [factories]:
            if (
                not isinstance(factory, dict)
                or str(factory.get("type", "")).casefold() not in policy.MANAGED_SPLIT_FACTORIES
            ):
                continue
            if workspace is None:
                raise DomainError(
                    "integration_precondition_failed",
                    "BatteryLand training split was not materialized",
                )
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
                    xq_raw_root = self._materialize_xq_raw(experiment_id, selected)
        if isinstance(shared_workspace, str):
            assert workspace is not None
            data_source_root: str | None = str(workspace)
        else:
            data_pool = selected.get("data_pool")
            data_source_root = data_pool if isinstance(data_pool, str) else None
        return _StagedData(
            selected=selected,
            workspace=workspace,
            shared=isinstance(shared_workspace, str),
            data_source_root=data_source_root,
            xq_raw_root=xq_raw_root,
        )

    def _allowed_source_roots(self, selected: Record) -> list[str]:
        source_aliases = selected.get("source_roots")
        if not isinstance(source_aliases, list) or not source_aliases:
            raise DomainError(
                "integration_precondition_failed", "Training split has no configured data source"
            )
        allowed: list[str] = []
        for alias in source_aliases:
            root = self.settings.source_roots.get(alias) if isinstance(alias, str) else None
            if root is None:
                raise DomainError(
                    "integration_precondition_failed", "Training split source is not configured"
                )
            allowed.append(str(root.resolve()))
        return allowed

    def _data_environment(
        self,
        *,
        data_source_root: object,
        allowed_source_roots: object,
        xq_raw_root: object,
    ) -> dict[str, str]:
        """Build the data variables an ordinary run and a federated client share."""
        environment: dict[str, str] = {}
        if data_source_root:
            if not isinstance(data_source_root, str):
                raise DomainError(
                    "integration_precondition_failed", "Training data source is invalid"
                )
            if not isinstance(allowed_source_roots, list) or not all(
                isinstance(root, str) for root in allowed_source_roots
            ):
                raise DomainError(
                    "integration_precondition_failed", "Training data source allowlist is invalid"
                )
            environment["BATTERYLAND_DATA_ROOT"] = data_source_root
            environment["BATTERYLAND_ALLOWED_SOURCE_ROOTS"] = json.dumps(allowed_source_roots)
        if xq_raw_root:
            xq_root = Path(str(xq_raw_root)).resolve()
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
        return environment

    def prepare_federated_client(self, request: Record) -> Record:
        """Prepare one federated client's private directory and data environment."""
        self.ensure_runtime()
        room_directory = _required_directory(request.get("room_directory"), "room")
        client_directory = _required_directory(request.get("client_directory"), "client")
        experiment_id = request.get("experiment_id")
        if not isinstance(experiment_id, str) or not experiment_id.strip():
            raise DomainError(
                "integration_precondition_failed", "Federated client has no experiment"
            )
        resources = request.get("resources")
        if not isinstance(resources, dict):
            raise DomainError(
                "integration_precondition_failed", "Federated client resources are missing"
            )
        selected = resources.get("splits")
        selected = selected.get("split") if isinstance(selected, dict) else None
        if not isinstance(selected, dict) or not isinstance(selected.get("provider_split"), dict):
            raise DomainError(
                "integration_precondition_failed", "Federated client split is missing"
            )
        split = cast(Record, selected["provider_split"])
        dataset = split.get("dataset")
        if not isinstance(dataset, str) or not dataset.strip():
            raise DomainError("invalid_input", "Client split must name its dataset")
        config = _read_room_config(room_directory)
        factory = _client_factory(config)
        parameters = factory.setdefault("params", {})
        assert isinstance(parameters, dict)
        # The room's values for these two settings never apply to a client.
        parameters["dataset"] = dataset
        staged = self._stage_data(
            config=config,
            resources=resources,
            experiment_id=experiment_id,
            expected_split_path=None,
            federated_client=True,
        )
        root_path = staged.workspace if staged.workspace is not None else staged.data_source_root
        if not isinstance(root_path, (str, Path)):
            raise DomainError(
                "integration_precondition_failed", "Federated client data root is missing"
            )
        parameters["root_path"] = str(root_path)
        split_path = client_directory / "split.json"
        publish_file(split_path, json.dumps(split, ensure_ascii=False, allow_nan=False).encode())
        # The framework builds the configured data factory before the task runs.
        # A client trains on its own split only when that factory reads this file.
        config = policy.bind_managed_split(config, split_path)
        publish_file(
            client_directory / "config.yaml",
            yaml.safe_dump(config, allow_unicode=True, sort_keys=False).encode(),
        )
        environment = self._data_environment(
            data_source_root=staged.data_source_root,
            allowed_source_roots=self._allowed_source_roots(staged.selected),
            xq_raw_root=staged.xq_raw_root,
        )
        return {"environment": environment}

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
        # Keep the run on the GPU it was scheduled on, whichever device the
        # provider would pick; a room controller passes it on to its clients.
        pinned = _pinned_device(prepared.get("requested_device"), environment)
        if pinned is not None:
            environment["CUDA_VISIBLE_DEVICES"] = pinned
        # The training interpreter merges the API's environment, so ambient room
        # credentials may still be present here.  Never hand them to an ordinary
        # training process; a federated run below adds back only what the managed
        # server provides.
        for name in FEDERATED_CREDENTIAL_VARIABLES:
            environment.pop(name, None)
        environment.pop("BATTERYLAND_ALLOWED_SOURCE_ROOTS", None)
        environment.update(
            self._data_environment(
                data_source_root=prepared.get("data_source_root"),
                allowed_source_roots=prepared.get("allowed_source_roots"),
                xq_raw_root=prepared.get("xq_raw_root"),
            )
        )
        if prepared.get("federated"):
            server = self.federated_server()
            connection = server.connection() if server is not None else None
            if connection is None:
                raise DomainError("provider_unavailable", _SERVER_NOT_RUNNING_MESSAGE)
            server_url, operator_token = connection
            # The controller reads both values from its environment; the token
            # must never appear in argv.
            environment[FEDERATED_SERVER_URL_ENV] = server_url
            environment[FEDERATED_OPERATOR_TOKEN_ENV] = operator_token
            entrypoint = Path(__file__).resolve().parents[1] / "federated" / "room"
            command = [
                str(self.worker.python),
                "-u",
                str(entrypoint / "room_controller.py"),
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

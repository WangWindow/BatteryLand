"""A deliberately small, framework-free reference training provider.

The fake exists to prove the plugin boundary: it implements every member of
:class:`batteryland.providers.interface.TrainingProvider` with standard-library
business logic and an in-memory catalog.  Its ``prepare``/``spawn`` pair launches
``fake_worker.py`` with the API's own interpreter, so the real result collector,
artifact scanner and checkpoint registration run against files produced without
DeepPlatform.

Tests select it with ``BATTERYLAND_PROVIDER=tests.providers.fake_provider:create_provider``.
Production deployments should keep using a real plugin.
"""

from __future__ import annotations

import hashlib
import json
import re
import sys
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import Any

import yaml

from batteryland.app.config import Settings
from batteryland.common.atomic import publish_file
from batteryland.common.errors import DomainError
from batteryland.common.processes import ProcessSupervisor
from batteryland.common.storage import storage_key
from batteryland.db.contracts import Record
from batteryland.providers.data_formats import SplitManifest
from batteryland.providers.federated import (
    FederatedServer,
    FederatedStrategySupport,
    FederatedSupport,
)
from batteryland.providers.records import (
    Decision,
    PreparedRun,
    ProcessReceipt,
    ProviderFacts,
    TaskDescriptor,
)

PROVIDER_NAME = "fake"
PROVIDER_COMMIT = "fake-provider-v1"
FEDERATED_TASK_TYPE = "FakeFederated"

_WORKER = Path(__file__).with_name("fake_worker.py")
_EXPORT_WORKER = Path(__file__).with_name("fake_export_worker.py")
_PARTITIONS = ("train", "val", "test")
_DEVICE = re.compile(r"auto|cpu|cuda:\d+")

_CONFIG_SCHEMA: Record = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "title": "Fake provider experiment configuration",
    "type": "object",
    "required": ["mate", "task", "datafactory"],
    "properties": {
        "mate": {
            "type": "object",
            "required": ["device"],
            "properties": {"device": {"enum": ["auto", "cpu", "cuda:0"]}},
        },
        "task": {"type": "object", "required": ["type"]},
        "datafactory": {"type": "object", "required": ["type", "params"]},
        "model": {"type": "object"},
    },
}

_COMPONENT_SPECS: tuple[Record, ...] = (
    {
        "scope": "model",
        "type": "fakemodel",
        "path": "components/models/fake_model.py",
        "schema": {
            "scope": "model",
            "type": "fakemodel",
            "params": [{"name": "hidden_size", "type": "int", "default": 16}],
            "required": [],
            "defaults": {"hidden_size": 16},
        },
    },
    {
        "scope": "optimizer",
        "type": "fakeoptimizer",
        "path": "components/optimizers/fake_optimizer.py",
        "schema": {
            "scope": "optimizer",
            "type": "fakeoptimizer",
            "params": [{"name": "lr", "type": "float", "default": 0.001}],
            "required": [],
            "defaults": {"lr": 0.001},
        },
    },
    {
        "scope": "datafactory",
        "type": "fakedatasetfactory",
        "path": "components/datafactory/fake_dataset.py",
        "schema": {
            "scope": "datafactory",
            "type": "fakedatasetfactory",
            "params": [{"name": "dataset", "type": "str"}],
            "required": ["dataset"],
        },
    },
)

_COMPONENT_SOURCES: dict[str, str] = {
    "components/models/fake_model.py": (
        "class FakeModel:\n"
        '    """A placeholder model used by the in-memory provider."""\n\n'
        "    def __init__(self, hidden_size=16):\n"
        "        self.hidden_size = hidden_size\n"
    ),
    "components/optimizers/fake_optimizer.py": (
        "class FakeOptimizer:\n"
        '    """A placeholder optimizer used by the in-memory provider."""\n\n'
        "    def __init__(self, lr=0.001):\n"
        "        self.lr = lr\n"
    ),
    "components/datafactory/fake_dataset.py": (
        "class FakeDatasetFactory:\n"
        '    """A placeholder data factory used by the in-memory provider."""\n\n'
        "    def __init__(self, dataset):\n"
        "        self.dataset = dataset\n"
    ),
}

_TASK_SPECS: tuple[Record, ...] = (
    {
        "scope": "task",
        "type": "FakeTrain",
        "params": [],
        "required": [],
    },
    {
        "scope": "task",
        "type": "FakeFinetune",
        "params": [{"name": "epochs", "type": "int", "default": 1}],
        "required": [],
    },
)

_TASK_KINDS = {
    "faketrain": TaskDescriptor("train", requires_checkpoint=False, evaluation_only=False),
    "fakefinetune": TaskDescriptor("finetune", requires_checkpoint=True, evaluation_only=False),
    # The federated task is declared by the capability, not by the catalog: the
    # provider's training process does not run it in-process.
    FEDERATED_TASK_TYPE.casefold(): TaskDescriptor(
        "federated", requires_checkpoint=False, evaluation_only=False
    ),
}

_FEDERATED_SUPPORT = FederatedSupport(
    runner="fake/federated-room/v1",
    task_type=FEDERATED_TASK_TYPE,
    parameters={
        "type": "object",
        "properties": {},
        "additionalProperties": False,
    },
    strategies=(
        FederatedStrategySupport(
            name="fedavg",
            parameters={"type": "object", "properties": {}, "additionalProperties": False},
            description="Weighted average of the client updates.",
        ),
    ),
)


def _digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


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


def _single_factory(config: Record) -> Record:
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
    return raw


def _task_type(config: Record) -> str:
    task = config.get("task")
    value = task.get("type") if isinstance(task, dict) else None
    return value.casefold() if isinstance(value, str) else ""


class _EmptyLabels:
    """The fake ships no labels; every lookup is simply absent."""

    def label(self, source: str, file_name: str) -> float | None:
        return None

    def label_file(self, source: str, file_name: str) -> str | None:
        return None


class _FakeDataFormats:
    """Minimal provider-owned split format with no built-ins and no labels."""

    def split_manifests(self) -> tuple[SplitManifest, ...] | None:
        return None

    def read_split(self, content: bytes) -> SplitManifest:
        try:
            payload = json.loads(content)
        except (TypeError, ValueError) as exc:
            raise DomainError("invalid_input", "Fake split is not valid JSON") from exc
        if (
            not isinstance(payload, dict)
            or set(payload) != {"dataset", *_PARTITIONS}
            or not isinstance(payload.get("dataset"), str)
            or not payload["dataset"].strip()
        ):
            raise DomainError("invalid_input", "Split import requires dataset, train, val and test")
        partitions: dict[str, tuple[str, ...]] = {}
        for partition in _PARTITIONS:
            members = payload[partition]
            if not isinstance(members, list) or any(
                not isinstance(item, str)
                or not item.strip()
                or item != item.strip()
                or "\x00" in item
                or "\\" in item
                or Path(item).name != item
                or item in {".", ".."}
                for item in members
            ):
                raise DomainError(
                    "invalid_input", f"Split {partition} must contain plain file names"
                )
            partitions[partition] = tuple(members)
        return SplitManifest(
            source_ref="",
            dataset=payload["dataset"],
            train=partitions["train"],
            val=partitions["val"],
            test=partitions["test"],
        )

    def provider_labels(self) -> _EmptyLabels:
        return _EmptyLabels()

    def dataset_labels(self, root: Path) -> _EmptyLabels:
        return _EmptyLabels()


class _UnavailableModelFeatures:
    """Domain-shift needs a real framework; report the missing capability."""

    _MESSAGE = (
        "The fake provider has no model-feature capability. Domain-shift analysis "
        "needs a provider that supplies model sources, architecture specifications "
        "and an embedding worker."
    )

    def _unavailable(self) -> DomainError:
        return DomainError("unsupported_capability", self._MESSAGE)

    def source(self, root: Path) -> Any:
        raise self._unavailable()

    def architectures(self, source: Any) -> list[Record]:
        raise self._unavailable()

    def specification(
        self,
        source: Any,
        model_type: str,
        parameters: Record,
        *,
        fill_defaults: bool,
    ) -> Any:
        raise self._unavailable()

    def run(
        self,
        request: Record,
        progress: Any,
    ) -> Record:
        raise self._unavailable()


class FakeProvider:
    """In-memory training provider that writes the files the core consumes."""

    def __init__(
        self,
        settings: Settings,
        *,
        experiment_root: Path | None = None,
        storage_root: Path | None = None,
    ) -> None:
        self.settings = settings
        self.storage_root = (storage_root or settings.data_dir).resolve()
        self.experiment_root = (experiment_root or self.storage_root / "experiments").resolve()
        self._runtime = (settings.data_dir / "fake-provider").resolve()
        self.supervisor = ProcessSupervisor()
        self._uploaded: dict[tuple[str, str], Record] = {}
        self._started = False
        self._write_sources()

    # ---- identity and lifecycle ----

    @property
    def runtime(self) -> Path:
        return self._runtime

    def revision(self) -> str:
        return PROVIDER_COMMIT

    def facts(self) -> ProviderFacts:
        return ProviderFacts(name=PROVIDER_NAME, revision=PROVIDER_COMMIT)

    def identity(self) -> str:
        for relative, content in _COMPONENT_SOURCES.items():
            path = self._runtime / relative
            try:
                actual = path.read_bytes()
            except OSError as exc:
                raise DomainError(
                    "provider_unavailable", "Fake provider sources are unavailable"
                ) from exc
            if path.is_symlink() or _digest(actual) != _digest(content.encode("utf-8")):
                raise DomainError("provider_unavailable", "Fake provider sources changed")
        return PROVIDER_COMMIT

    def environment(self) -> dict[str, str]:
        return {
            "PYTHONDONTWRITEBYTECODE": "1",
            "FAKE_PROVIDER_REVISION": PROVIDER_COMMIT,
        }

    def start(self) -> None:
        self._started = True

    def prune_runtime(self, keep: set[str]) -> list[str]:
        """This provider owns no revision-scoped runtime to prune."""
        return []

    def close(self) -> None:
        self._started = False

    # ---- catalog and schemas ----

    def config_schema(self) -> Record:
        return deepcopy(_CONFIG_SCHEMA)

    def tasks(self) -> list[Record]:
        return [deepcopy(schema) for schema in _TASK_SPECS]

    def components(self, scope: str | None = None) -> list[Record]:
        values = [self._component_record(spec) for spec in _COMPONENT_SPECS]
        values.extend(deepcopy(value) for value in self._uploaded.values())
        if scope is not None:
            values = [value for value in values if value["scope"] == scope.casefold()]
        return values

    def update(self, scope: str, name: str, filename: str, content: bytes) -> Record:
        record = self._find_uploaded(scope, name)
        if record is None:
            raise DomainError("not_found", "Uploaded component not found")
        path = self._runtime / record["path"]
        path.write_bytes(content)
        record["source_hash"] = _digest(content)
        return deepcopy(record)

    def delete_uploaded(self, relative_path: str) -> None:
        matches = [key for key, value in self._uploaded.items() if value["path"] == relative_path]
        for key in matches:
            self._uploaded.pop(key, None)
        path = self._runtime / relative_path
        if path.is_file() and not path.is_symlink():
            path.unlink()

    def schema(self, scope: str, name: str) -> Record:
        value = next(
            (item for item in self.components(scope) if item["type"].casefold() == name.casefold()),
            None,
        )
        if value is None:
            raise DomainError("not_found", "Component not found")
        return deepcopy(value["schema"])

    def upload(self, scope: str, filename: str, content: bytes) -> Record:
        name = Path(filename).stem.casefold()
        if Path(filename).suffix.casefold() != ".py" or not name:
            raise DomainError("invalid_input", "Fake components must be Python files")
        relative = f"uploaded/{scope.casefold()}/{Path(filename).name}"
        path = self._runtime / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        record = {
            "scope": scope.casefold(),
            "type": name,
            "path": relative,
            "source_hash": _digest(content),
            "provider_commit": PROVIDER_COMMIT,
            "origin": "uploaded",
            "schema": {
                "scope": scope.casefold(),
                "type": name,
                "params": [],
                "required": [],
            },
        }
        self._uploaded[(scope.casefold(), name)] = record
        return {
            "activation": "next_experiment",
            "sha256": record["source_hash"],
            "components": [deepcopy(record)],
        }

    # ---- validation and checkpoints ----

    def validate_structure(self, config: Record) -> Record:
        if not isinstance(config, dict):
            raise DomainError("invalid_input", "Configuration must be an object")
        mate = config.get("mate")
        device = mate.get("device") if isinstance(mate, dict) else None
        if not isinstance(device, str) or _DEVICE.fullmatch(device) is None:
            raise DomainError("invalid_input", "Configuration requires a valid device")
        if _task_type(config) not in _TASK_KINDS:
            raise DomainError(
                "invalid_input", "Configuration requires a FakeTrain or FakeFinetune task"
            )
        if not isinstance(config.get("datafactory"), dict):
            raise DomainError("invalid_input", "Configuration requires a data factory")
        return {"valid": True, "components": self.components()}

    def inspect_checkpoint(self, weights_path: Path) -> Record:
        if weights_path.is_symlink() or not weights_path.is_file():
            raise DomainError("invalid_input", "Checkpoint weights are missing")
        size = weights_path.stat().st_size
        if weights_path.suffix.casefold() == ".safetensors" and size < 8:
            raise DomainError("invalid_input", "Safetensors header is missing")
        return {"format": "fake-safetensors", "size": size, "model_type": "FakeModel"}

    def check_checkpoint(self, config: Record, weights_path: Path) -> Record:
        if weights_path.is_symlink() or not weights_path.is_file():
            raise DomainError("invalid_input", "Checkpoint weights are missing")
        return {"matches": True, "differences": []}

    def write_pretrain(self, source: Path, target: Path) -> Record:
        content = source.read_bytes()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
        return {"sha256": _digest(content), "size": len(content)}

    # ---- process control ----

    def prepare(self, materialized: Record) -> PreparedRun:
        snapshot = materialized["snapshot"]
        if self.identity() != snapshot.get("provider_commit"):
            raise DomainError(
                "integration_precondition_failed", "Provider changed after submission"
            )
        experiment_id = str(materialized["experiment_id"])
        directory = (self.experiment_root / experiment_id / "runs" / "fake").resolve()
        if not directory.is_relative_to(self.experiment_root):
            raise DomainError(
                "needs_reconciliation", "Provider output directory is outside the managed root"
            )
        config_bytes = Path(materialized["config_path"]).read_bytes()
        publish_file(directory / "config.yaml", config_bytes)
        config_sha256 = _digest(config_bytes)
        resources = snapshot.get("resources", {})
        checkpoint = resources.get("checkpoint")
        federated = resources.get("federated")
        if federated is not None:
            # The reference provider stands in for the platform coordinator's
            # room preparation: the plan is the shared file contract with the
            # federated engine, so reuse its one writer.
            from batteryland.providers.deeplatform.execution.federated_inputs import (
                federated_settings,
                write_room_plan,
            )

            write_room_plan(directory, federated_settings(federated), checkpoint)
        return {
            "experiment_id": experiment_id,
            "intent_id": materialized["intent_id"],
            "directory": str(directory),
            "config_sha256": config_sha256,
            "runtime": self.revision(),
            "directory_ref": storage_key(self.storage_root, directory),
            "input_manifest_sha256": materialized["input_manifest_sha256"],
            "provider_config_sha256": config_sha256,
            "requested_device": snapshot["native_config"]["mate"]["device"],
            "provider_commit": self.identity(),
            "checkpoint": checkpoint,
            "federated": federated is not None,
        }

    def attach_federated_server(self, server: Callable[[], FederatedServer | None]) -> None:
        """Accept the platform's server; the fake provider starts no controller."""
        self.federated_server = server

    def prepare_federated_client(self, request: Record) -> Record:
        """Write one client directory as the reference provider would stage it."""
        room_directory = _required_directory(request.get("room_directory"), "room")
        client_directory = _required_directory(request.get("client_directory"), "client")
        resources = request.get("resources")
        if not isinstance(resources, dict):
            raise DomainError(
                "integration_precondition_failed", "Federated client resources are missing"
            )
        splits = resources.get("splits")
        selected = splits.get("split") if isinstance(splits, dict) else None
        if not isinstance(selected, dict) or not isinstance(selected.get("provider_split"), dict):
            raise DomainError(
                "integration_precondition_failed", "Federated client split is missing"
            )
        split = selected["provider_split"]
        dataset = split.get("dataset") if isinstance(split, dict) else None
        if not isinstance(dataset, str) or not dataset.strip():
            raise DomainError("invalid_input", "Client split must name its dataset")
        config_path = room_directory / "config.yaml"
        if config_path.is_symlink() or not config_path.is_file():
            raise DomainError(
                "integration_precondition_failed", "The federated room config.yaml is unavailable"
            )
        config = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        if not isinstance(config, dict):
            raise DomainError(
                "integration_precondition_failed",
                "The federated room config.yaml must be an object",
            )
        factory = _single_factory(config)
        parameters = factory.setdefault("params", {})
        assert isinstance(parameters, dict)
        parameters["dataset"] = dataset
        data_root = selected.get("workspace") or selected.get("data_pool")
        if isinstance(data_root, str):
            parameters["root_path"] = data_root
        split_path = client_directory / "split.json"
        publish_file(split_path, json.dumps(split, ensure_ascii=False, allow_nan=False).encode())
        parameters["split_file"] = str(split_path.resolve())
        publish_file(
            client_directory / "config.yaml",
            yaml.safe_dump(config, allow_unicode=True, sort_keys=False).encode(),
        )
        environment: dict[str, str] = {}
        if isinstance(data_root, str):
            environment["BATTERYLAND_DATA_ROOT"] = data_root
            allowed: list[str] = []
            aliases = selected.get("source_roots")
            for alias in aliases if isinstance(aliases, list) else []:
                root = self.settings.source_roots.get(alias) if isinstance(alias, str) else None
                if root is not None:
                    allowed.append(str(root.resolve()))
            environment["BATTERYLAND_ALLOWED_SOURCE_ROOTS"] = json.dumps(allowed)
            if str(factory.get("type", "")).casefold() == "batterylifexqdateset":
                environment["BATTERYLAND_XQ_RAW_ROOT"] = data_root
        return {"environment": environment}

    def spawn(self, prepared: PreparedRun) -> ProcessReceipt:
        if self.identity() != prepared.get("provider_commit"):
            raise DomainError(
                "integration_precondition_failed", "Provider changed after preparation"
            )
        if prepared.get("runtime") != self.revision():
            raise DomainError(
                "integration_precondition_failed",
                "Provider runtime changed after preparation",
            )
        directory = Path(prepared["directory"]).resolve()
        if not directory.is_relative_to(self.experiment_root) or directory.is_symlink():
            raise DomainError(
                "integration_precondition_failed", "Provider output directory is unsafe"
            )
        process = self.supervisor.start(
            [sys.executable, "-u", str(_WORKER), "--directory", str(directory)],
            directory,
            str(prepared["experiment_id"]),
            cwd=directory,
            environment=self.environment(),
        )
        return process | {
            "intent_id": prepared["intent_id"],
            "input_manifest_sha256": prepared["input_manifest_sha256"],
            "provider_config_sha256": prepared["provider_config_sha256"],
            "directory_ref": prepared["directory_ref"],
            "requested_device": prepared["requested_device"],
            "effective_device": None,
            "provider_commit": self.identity(),
            "runtime": self.revision(),
            "checkpoint": prepared.get("checkpoint"),
        }

    def observe(self, receipt: ProcessReceipt) -> Record:
        return self.supervisor.observe(receipt)

    def signal(self, receipt: ProcessReceipt, stage: str) -> Record:
        return self.supervisor.signal(receipt, stage)

    # ---- policy ----

    def normalize_config(self, config: Record) -> Record:
        return deepcopy(config)

    def task_descriptor(self, task_type: str | None) -> TaskDescriptor:
        if not isinstance(task_type, str):
            return _TASK_KINDS["faketrain"]
        return _TASK_KINDS.get(task_type.casefold(), _TASK_KINDS["faketrain"])

    def task_for(self, config: Record) -> TaskDescriptor:
        return self.task_descriptor(_task_type(config))

    def managed_split_factories(self) -> frozenset[str]:
        return frozenset()

    def evaluate(self, config: Record, split: Record) -> Decision:
        if not isinstance(split, dict):
            raise DomainError("invalid_input", "Split must be an object")
        factory = config.get("datafactory")
        params = factory.get("params") if isinstance(factory, dict) else None
        dataset = params.get("dataset") if isinstance(params, dict) else None
        if isinstance(dataset, str) and dataset != split.get("dataset"):
            raise DomainError("invalid_input", "Config dataset must match the split dataset")
        if any(not split.get(partition) for partition in _PARTITIONS):
            return Decision(supported=False, limitations=("empty_training_partition",))
        return Decision(supported=True, limitations=())

    def structure_config(self, config: Record) -> Record:
        return config

    def bind_managed_split(self, config: Record, split_file: Path) -> Record:
        return deepcopy(config)

    def normalize_claimed_versions(
        self, versions: list[str], components: list[Record]
    ) -> list[str]:
        return list(versions)

    def export_script(self) -> Path:
        return _EXPORT_WORKER

    # ---- provider-owned formats ----

    def data_formats(self) -> _FakeDataFormats:
        return _FakeDataFormats()

    def model_features(self) -> _UnavailableModelFeatures:
        return _UnavailableModelFeatures()

    def federated_support(self) -> FederatedSupport:
        return _FEDERATED_SUPPORT

    # ---- internals ----

    def _write_sources(self) -> None:
        for relative, content in _COMPONENT_SOURCES.items():
            path = self._runtime / relative
            path.parent.mkdir(parents=True, exist_ok=True)
            if not path.is_file() or path.is_symlink() or path.read_bytes() != content.encode():
                path.write_bytes(content.encode("utf-8"))

    def _component_record(self, spec: Record) -> Record:
        content = _COMPONENT_SOURCES[str(spec["path"])].encode("utf-8")
        return {
            "scope": spec["scope"],
            "type": spec["type"],
            "path": spec["path"],
            "source_hash": _digest(content),
            "provider_commit": PROVIDER_COMMIT,
            "origin": "provider",
            "schema": deepcopy(spec["schema"]),
        }

    def _find_uploaded(self, scope: str, name: str) -> Record | None:
        return self._uploaded.get((scope.casefold(), name.casefold()))


def create_provider(
    settings: Settings,
    *,
    experiment_root: Path | None = None,
    storage_root: Path | None = None,
) -> FakeProvider:
    """Entry point used by ``module:factory`` provider selection."""
    return FakeProvider(
        settings,
        experiment_root=experiment_root,
        storage_root=storage_root,
    )

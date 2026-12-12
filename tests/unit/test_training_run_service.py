import hashlib
import json
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
import yaml

from batteryland.app.config import Settings
from batteryland.common.errors import DomainError
from batteryland.common.storage import LocalSourceFiles
from batteryland.datasets.assets.service import ResourceService
from batteryland.datasets.splits.service import SplitService
from batteryland.db.documents.store import SQLiteDocumentStore
from batteryland.experiments.document.receipt import issue_receipt
from batteryland.experiments.training.resources import (
    BatteryFileResolver,
    DuplicateMemberFileName,
)
from batteryland.experiments.training.runs import StartCommand, TrainingRunService
from batteryland.providers.deeplatform import constants
from batteryland.providers.deeplatform.gateway import PROVIDER_COMMIT
from batteryland.providers.deeplatform.validation import policy
from batteryland.providers.records import Decision
from tests.app_support import open_database
from tests.support import train_config

SECRET = "local-validation-secret"
CONFIG = train_config(seed=7, experiment="custom", dataset="custom")
LEGACY_CONFIG = CONFIG.replace("BatteryLifeDatasetFactory", "BatteryLandBatteryLifeDatasetFactory")
XQ_CONFIG = CONFIG.replace("BatteryLifeDatasetFactory", "BatteryLifeXQDateset")
COMPONENTS = [
    {
        "scope": "datafactory",
        "type": "batterylifedatasetfactory",
        "source_hash": "provider-hash",
    }
]


class GatewayStub:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.runtime = settings.data_dir / "plugins"
        self.prepared_config = None

    def identity(self):
        return PROVIDER_COMMIT

    def revision(self):
        return PROVIDER_COMMIT

    def normalize_config(self, config):
        return policy.normalize_config(config)

    def task_descriptor(self, task_type):
        return constants.task_kind(task_type)

    def task_for(self, config):
        return constants.kind_for_config(config)

    def structure_config(self, config):
        return constants.with_pretrain_placeholder(config)

    def normalize_claimed_versions(self, versions, components):
        return policy.normalize_claimed_versions(versions, components)

    def managed_split_factories(self):
        return policy.MANAGED_SPLIT_FACTORIES

    def evaluate(self, config, split):
        decision = policy.evaluate(
            config,
            split,
            policy.SplitFacts(builtin=policy.is_builtin_split(self.runtime, split)),
        )
        return Decision(decision.supported, decision.limitations)

    def bind_managed_split(self, config, split_file):
        bound = deepcopy(config)
        factory = policy.battery_factory(bound)
        if (
            factory is not None
            and str(factory.get("type", "")).casefold() in policy.MANAGED_SPLIT_FACTORIES
        ):
            factory.setdefault("params", {})["split_file"] = str(Path(split_file).resolve())
        return bound

    def validate_structure(self, config):
        return {"valid": True, "components": COMPONENTS}

    def check_checkpoint(self, config, weights_path):
        return {"matches": True, "differences": []}

    def components(self):
        return COMPONENTS

    def prepare(self, materialized):
        self.prepared_config = materialized["snapshot"]["native_config"]
        path = Path(materialized["splits"]["split"]["path"])
        assert self.prepared_config["datafactory"]["params"]["split_file"] == str(path)
        provider_split = materialized["snapshot"]["resources"]["splits"]["split"]["provider_split"]
        assert json.loads(path.read_text(encoding="utf-8")) == provider_split
        checkpoint = materialized["snapshot"]["resources"].get("checkpoint")
        if checkpoint is not None:
            assert self.prepared_config["mate"]["pretrain_path"] == checkpoint["directory"]
        directory = (
            self.settings.data_dir
            / "experiments"
            / materialized["experiment_id"]
            / "runs"
            / materialized["experiment_id"]
        )
        return {
            "experiment_id": materialized["experiment_id"],
            "intent_id": materialized["intent_id"],
            "directory": str(directory),
            "directory_ref": str(directory.relative_to(self.settings.data_dir)),
            "provider_config_sha256": materialized["config_sha256"],
            "input_manifest_sha256": materialized["input_manifest_sha256"],
            "checkpoint": checkpoint,
        }

    def spawn(self, prepared):
        result = {
            "experiment_id": prepared["experiment_id"],
            "intent_id": prepared["intent_id"],
        }
        if prepared.get("checkpoint") is not None:
            result["checkpoint"] = prepared["checkpoint"]
        return result


def create_service(
    tmp_path: Path,
    *,
    dataset: str = "custom",
    builtin: bool = False,
    checkpoints=None,
):
    root = tmp_path / "pool"
    root.mkdir()
    for name in ("a.pkl", "b.pkl", "c.pkl"):
        (root / name).write_bytes(name.encode())
    settings = Settings(
        data_dir=tmp_path / "platform",
        source_roots={"pool": root},
        validation_secret=SECRET,
    )
    database = open_database(settings.data_dir / "platform.sqlite")
    resources = ResourceService(database.unit_of_work, LocalSourceFiles(settings.source_roots))
    source = resources.create_source("Pool", "pool")
    resources.import_batteries(
        source["id"], [{"file_name": name} for name in ("a.pkl", "b.pkl", "c.pkl")]
    )
    batteries = resources.list_batteries({"source_id": source["id"]}, 1, 10)["items"]
    batteries_by_name = {item["file_name"]: item["id"] for item in batteries}
    revision = resources.list_sources(1, 10)["items"][0]["revision"]
    splits = SplitService(database.unit_of_work, SQLiteDocumentStore(database.unit_of_work))
    split = splits.create(
        {
            "name": dataset,
            "source_selections": [
                {
                    "source_id": source["id"],
                    "expected_revision": revision,
                    "battery_ids": list(batteries_by_name.values()),
                }
            ],
            "method": "manual",
            "partitions": {
                "train": [batteries_by_name["a.pkl"]],
                "val": [batteries_by_name["b.pkl"]],
                "test": [batteries_by_name["c.pkl"]],
            },
        }
    )
    if builtin:
        folder = settings.data_dir / "plugins/datasets/batteryLife/data_split"
        folder.mkdir(parents=True, exist_ok=True)
        (folder / f"{dataset}.json").write_text(
            json.dumps(
                {
                    "dataset": dataset,
                    "train": ["a.pkl"],
                    "val": ["b.pkl"],
                    "test": ["c.pkl"],
                }
            ),
            encoding="utf-8",
        )
    gateway = GatewayStub(settings)
    return (
        TrainingRunService(settings, gateway, splits, checkpoints=checkpoints),
        gateway,
        split,
    )


def test_custom_split_validation_signs_execution_supported_inputs(tmp_path: Path):
    service, _, split = create_service(tmp_path)

    result = service.validate(CONFIG, split["id"], split["version"])

    assert result["execution_supported"] is True
    assert result["limitations"] == []
    assert result["receipt"]["execution_supported"] is True


def test_retired_factory_name_is_normalized_for_validation_and_submission(tmp_path: Path):
    service, gateway, split = create_service(tmp_path)

    validation = service.validate(LEGACY_CONFIG, split["id"], split["version"])

    assert validation["execution_supported"] is True
    assert validation["limitations"] == []
    assert validation["config"]["datafactory"]["type"] == "BatteryLifeDatasetFactory"
    result = service.start(
        StartCommand(
            experiment_id="experiment-1",
            intent_id="intent-1",
            resolved_device="cuda:0",
            config_text=LEGACY_CONFIG,
            split_text=validation["split_text"],
            split_id=split["id"],
            split_version=split["version"],
            receipt=validation["receipt"],
        )
    )

    assert gateway.prepared_config is not None
    assert gateway.prepared_config["datafactory"]["type"] == "BatteryLifeDatasetFactory"
    assert result == {"experiment_id": "experiment-1", "intent_id": "intent-1"}


def test_receipt_issued_for_the_retired_factory_still_starts_a_saved_draft(tmp_path: Path):
    service, gateway, split = create_service(tmp_path)
    validation = service.validate(LEGACY_CONFIG, split["id"], split["version"])
    legacy_receipt = issue_receipt(
        LEGACY_CONFIG,
        validation["split_text"],
        PROVIDER_COMMIT,
        ["datafactory:batterylandbatterylifedatasetfactory:adapter-hash"],
        SECRET,
        execution_supported=True,
        split_ref={"id": split["id"], "version": split["version"]},
    )

    result = service.start(
        StartCommand(
            experiment_id="experiment-1",
            intent_id="intent-1",
            resolved_device="cuda:0",
            config_text=LEGACY_CONFIG,
            split_text=validation["split_text"],
            split_id=split["id"],
            split_version=split["version"],
            receipt=legacy_receipt,
        )
    )

    assert gateway.prepared_config is not None
    assert gateway.prepared_config["datafactory"]["type"] == "BatteryLifeDatasetFactory"
    assert result == {"experiment_id": "experiment-1", "intent_id": "intent-1"}


def test_custom_split_validation_accepts_empty_platform_managed_split_file(tmp_path: Path):
    service, _, split = create_service(tmp_path)
    config = CONFIG.replace("    dataset: custom\n", "    dataset: custom\n    split_file: null\n")

    result = service.validate(config, split["id"], split["version"])

    assert result["execution_supported"] is True


def test_custom_split_validation_rejects_user_supplied_split_file(tmp_path: Path):
    service, _, split = create_service(tmp_path)
    config = CONFIG.replace(
        "    dataset: custom\n", "    dataset: custom\n    split_file: /tmp/split.json\n"
    )

    with pytest.raises(DomainError, match="split_file is assigned by the platform"):
        service.validate(config, split["id"], split["version"])


def test_custom_split_requires_matching_config_dataset(tmp_path: Path):
    service, _, split = create_service(tmp_path)
    mismatched = CONFIG.replace("dataset: custom", "dataset: another")

    with pytest.raises(DomainError, match="Config dataset must match the split dataset") as error:
        service.validate(mismatched, split["id"], split["version"])

    assert error.value.symbol == "invalid_input"


def test_xq_factory_accepts_a_custom_split_and_submission_assigns_the_split_file(
    tmp_path: Path,
):
    service, gateway, split = create_service(tmp_path)

    result = service.validate(XQ_CONFIG, split["id"], split["version"])

    assert result["execution_supported"] is True
    assert result["limitations"] == []
    submitted = service.start(
        StartCommand(
            experiment_id="experiment-1",
            intent_id="intent-1",
            resolved_device="cuda:0",
            config_text=XQ_CONFIG,
            split_text=result["split_text"],
            split_id=split["id"],
            split_version=split["version"],
            receipt=result["receipt"],
        )
    )

    split_path = service.experiment_root / "experiment-1/inputs/split.json"
    assert gateway.prepared_config is not None
    assert gateway.prepared_config["datafactory"]["params"]["split_file"] == str(split_path)
    assert split_path.stat().st_mode & 0o222 == 0
    assert submitted == {"experiment_id": "experiment-1", "intent_id": "intent-1"}


def test_xq_factory_accepts_the_exact_builtin_split(tmp_path: Path):
    service, gateway, split = create_service(tmp_path, dataset="demo", builtin=True)
    config = XQ_CONFIG.replace("dataset: custom", "dataset: demo")

    result = service.validate(config, split["id"], split["version"])

    assert result["execution_supported"] is True
    assert result["limitations"] == []
    submitted = service.start(
        StartCommand(
            experiment_id="experiment-1",
            intent_id="intent-1",
            resolved_device="cuda:0",
            config_text=config,
            split_text=result["split_text"],
            split_id=split["id"],
            split_version=split["version"],
            receipt=result["receipt"],
        )
    )

    split_path = service.experiment_root / "experiment-1/inputs/split.json"
    assert gateway.prepared_config is not None
    assert gateway.prepared_config["datafactory"]["params"]["split_file"] == str(split_path)
    assert submitted == {"experiment_id": "experiment-1", "intent_id": "intent-1"}


def test_start_materializes_the_custom_split_path_for_one_experiment(tmp_path: Path):
    service, gateway, split = create_service(tmp_path)
    validation = service.validate(CONFIG, split["id"], split["version"])

    result = service.start(
        StartCommand(
            experiment_id="experiment-1",
            intent_id="intent-1",
            resolved_device="cuda:0",
            config_text=CONFIG,
            split_text=validation["split_text"],
            split_id=split["id"],
            split_version=split["version"],
            receipt=validation["receipt"],
        )
    )

    split_path = service.experiment_root / "experiment-1/inputs/split.json"
    assert gateway.prepared_config is not None
    assert gateway.prepared_config["datafactory"]["params"]["split_file"] == str(split_path)
    assert split_path.stat().st_mode & 0o222 == 0
    assert result == {"experiment_id": "experiment-1", "intent_id": "intent-1"}


FINETUNE_CONFIG = (
    CONFIG
    + """task: {type: BatteryLifeFinetune}
model:
  type: CPMLP
  params: {d_model: 8}
"""
)


class CheckpointStub:
    id = "checkpoint-1"
    weights = b"\x02\x00\x00\x00\x00\x00\x00\x00{}"

    def __init__(self, *, matches: bool = True, scalers: bool = True) -> None:
        self.matches = matches
        self.scalers = scalers

    def receipt_ref(self, identity, *, strict=True):
        return {
            "id": identity,
            "weights_sha256": "a" * 64,
            "label_scaler_sha256": "b" * 64,
            "life_class_scaler_sha256": "c" * 64,
        }

    def get(self, identity):
        files = [
            {
                "role": "weights",
                "name": "model.safetensors",
                "sha256": "a" * 64,
                "size": len(self.weights),
            }
        ]
        if self.scalers:
            files.extend(
                {
                    "role": role,
                    "name": role,
                    "sha256": value * 64,
                    "size": 1,
                }
                for role, value in (("label_scaler", "b"), ("life_class_scaler", "c"))
            )
        return {"id": identity, "name": "stub", "files": files}

    def missing_scalers(self, identity):
        return [] if self.scalers else ["label_scaler", "life_class_scaler"]

    def weights_path(self, identity):
        return Path("/tmp/unused.safetensors")

    def materialize(self, identity, target):
        target.mkdir(parents=True, exist_ok=True)
        written = []
        for item in self.get(identity)["files"]:
            content = self.weights if item["role"] == "weights" else b"x"
            path = target / item["name"]
            path.write_bytes(content)
            written.append(
                {
                    "role": item["role"],
                    "name": item["name"],
                    "sha256": item["sha256"],
                    "size": len(content),
                }
            )
        return {"bundle_id": identity, "directory": str(target), "files": written}


def test_start_materializes_a_bound_checkpoint_and_records_its_hashes(tmp_path: Path):
    checkpoints = CheckpointStub()
    service, gateway, split = create_service(tmp_path, checkpoints=checkpoints)

    validation = service.validate(FINETUNE_CONFIG, split["id"], split["version"], checkpoints.id)

    assert validation["execution_supported"] is True
    assert validation["limitations"] == []
    assert validation["checkpoint"]["matches"] is True
    result = service.start(
        StartCommand(
            experiment_id="experiment-1",
            intent_id="intent-1",
            resolved_device="cuda:0",
            config_text=FINETUNE_CONFIG,
            split_text=validation["split_text"],
            split_id=split["id"],
            split_version=split["version"],
            receipt=validation["receipt"],
            checkpoint_id=checkpoints.id,
        )
    )

    pretrain = service.experiment_root / "experiment-1/inputs/pretrain"
    assert (pretrain / "model.safetensors").read_bytes() == checkpoints.weights
    assert (pretrain / "label_scaler").is_file()
    assert gateway.prepared_config is not None
    assert gateway.prepared_config["mate"]["pretrain_path"] == str(pretrain)
    assert result["checkpoint"]["bundle_id"] == checkpoints.id
    assert {item["role"] for item in result["checkpoint"]["files"]} == {
        "weights",
        "label_scaler",
        "life_class_scaler",
    }
    assert all(len(item["sha256"]) == 64 for item in result["checkpoint"]["files"])


def test_checkpoint_validation_reports_a_model_mismatch(tmp_path: Path):
    checkpoints = CheckpointStub()
    service, gateway, split = create_service(tmp_path, checkpoints=checkpoints)
    gateway.check_checkpoint = lambda config, path: {
        "matches": False,
        "differences": [{"name": "encoder.weight", "reason": "shape"}],
    }

    validation = service.validate(FINETUNE_CONFIG, split["id"], split["version"], checkpoints.id)

    assert validation["execution_supported"] is False
    assert validation["limitations"] == ["checkpoint_model_mismatch"]
    assert validation["checkpoint"]["differences"] == [
        {"name": "encoder.weight", "reason": "shape"}
    ]


def with_envelope(
    config_text: str,
    *,
    name: str,
    split_id: str | None = None,
    split_version: int | None = None,
    federated_split_id: str | None = None,
    checkpoint: str | None = None,
) -> str:
    document = yaml.safe_load(config_text)
    envelope: dict = {"name": name}
    if federated_split_id is not None:
        envelope["federated_split"] = federated_split_id
    else:
        envelope["split"] = {"id": split_id, "version": split_version}
    if checkpoint is not None:
        envelope["checkpoint"] = checkpoint
    return yaml.safe_dump(
        {"batteryland": envelope, **document},
        allow_unicode=True,
        sort_keys=False,
    )


def test_envelope_configuration_is_validated_and_started_as_native_config(tmp_path: Path):
    service, gateway, split = create_service(tmp_path)
    config_text = with_envelope(
        CONFIG,
        name="listed",
        split_id=split["id"],
        split_version=split["version"],
    )

    validation = service.validate(config_text, split["id"], split["version"])

    assert validation["execution_supported"] is True
    assert "batteryland" not in validation["config"]
    assert (
        validation["receipt"]["config_sha256"] == hashlib.sha256(config_text.encode()).hexdigest()
    )
    result = service.start(
        StartCommand(
            experiment_id="experiment-1",
            intent_id="intent-1",
            resolved_device="cuda:0",
            config_text=config_text,
            split_text=validation["split_text"],
            split_id=split["id"],
            split_version=split["version"],
            receipt=validation["receipt"],
        )
    )

    assert result == {"experiment_id": "experiment-1", "intent_id": "intent-1"}
    assert gateway.prepared_config is not None
    assert "batteryland" not in gateway.prepared_config


def test_envelope_configuration_rejects_mismatched_split_reference(tmp_path: Path):
    service, _, split = create_service(tmp_path)
    config_text = with_envelope(
        CONFIG,
        name="listed",
        split_id=split["id"],
        split_version=split["version"],
    )

    with pytest.raises(DomainError) as error:
        service.validate(config_text, split["id"], split["version"] + 1)

    assert error.value.symbol == "invalid_input"
    assert "batteryland.split" in error.value.message


def test_envelope_configuration_rejects_a_checkpoint_for_plain_training(tmp_path: Path):
    service, _, split = create_service(tmp_path)
    config_text = with_envelope(
        CONFIG,
        name="listed",
        split_id=split["id"],
        split_version=split["version"],
        checkpoint="checkpoint-1",
    )

    with pytest.raises(DomainError) as error:
        service.validate(config_text, split["id"], split["version"], "checkpoint-1")

    assert error.value.symbol == "invalid_input"
    assert "not supported" in error.value.message


def test_duplicate_member_file_name_is_typed_with_the_existing_contract(tmp_path: Path):
    first = tmp_path / "first"
    second = tmp_path / "second"
    first.mkdir()
    second.mkdir()
    (first / "a.pkl").write_bytes(b"a")
    (second / "a.pkl").write_bytes(b"a")
    resolver = BatteryFileResolver({"first": first, "second": second})

    with pytest.raises(DuplicateMemberFileName) as error:
        resolver.resolve_members(
            [
                {
                    "id": "one",
                    "source_id": "first-source",
                    "root_alias": "first",
                    "file_name": "a.pkl",
                    "relative_key": "a.pkl",
                },
                {
                    "id": "two",
                    "source_id": "second-source",
                    "root_alias": "second",
                    "file_name": "a.pkl",
                    "relative_key": "a.pkl",
                },
            ]
        )

    assert error.value.symbol == "invalid_input"
    assert (
        error.value.message
        == "BatteryLife training cannot disambiguate identical file names across sources"
    )
    assert error.value.details == {"file_name": "a.pkl"}


def test_validation_classifies_a_typed_duplicate_name_limitation(tmp_path: Path):
    service, _, split = create_service(tmp_path)

    def duplicate_resources(
        binding: dict,
        experiment_id: str | None = None,
        config: dict | None = None,
    ) -> dict:
        raise DuplicateMemberFileName("a.pkl")

    service._resources = duplicate_resources

    result = service.validate(CONFIG, split["id"], split["version"])

    assert result["execution_supported"] is False
    assert result["limitations"] == ["ambiguous_member_file_names"]


def test_validation_without_a_federated_service_still_signs_a_limitation(tmp_path: Path):
    service, gateway, _ = create_service(tmp_path)
    gateway.federated_support = lambda: None

    result = service.validate(CONFIG, federated_split_id="missing")

    assert result["execution_supported"] is False
    assert "federated_split_unusable" in result["limitations"]
    assert result["receipt"]["split_ref"] == {"federated_id": "missing"}
    assert result["receipt"]["execution_supported"] is False


def test_start_checks_split_text_only_after_the_receipt_is_verified(tmp_path: Path):
    service, _, split = create_service(tmp_path)
    validation = service.validate(CONFIG, split["id"], split["version"])

    with pytest.raises(DomainError) as error:
        service.start(
            StartCommand(
                experiment_id="experiment-1",
                intent_id="intent-1",
                resolved_device="cuda:0",
                config_text=CONFIG,
                split_text=validation["split_text"] + "\n",
                split_id=split["id"],
                split_version=split["version"],
                receipt=validation["receipt"],
            )
        )

    assert error.value.symbol == "invalid_input"
    assert error.value.message == "Validation receipt does not match the input"


def test_start_accepts_a_receipt_older_than_the_save_ttl(tmp_path: Path):
    service, _, split = create_service(tmp_path)
    validation = service.validate(CONFIG, split["id"], split["version"])
    receipt = issue_receipt(
        CONFIG,
        validation["split_text"],
        PROVIDER_COMMIT,
        validation["receipt"]["component_versions"],
        SECRET,
        issued_at=datetime.now(UTC) - timedelta(hours=2),
        execution_supported=True,
        split_ref={"id": split["id"], "version": split["version"]},
    )

    result = service.start(
        StartCommand(
            experiment_id="experiment-1",
            intent_id="intent-1",
            resolved_device="cuda:0",
            config_text=CONFIG,
            split_text=validation["split_text"],
            split_id=split["id"],
            split_version=split["version"],
            receipt=receipt,
        )
    )

    assert result == {"experiment_id": "experiment-1", "intent_id": "intent-1"}

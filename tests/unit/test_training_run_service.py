import json
from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.common.storage import LocalSourceFiles
from batteryland.config import Settings
from batteryland.datasets.assets.service import ResourceService
from batteryland.datasets.splits.service import SplitService
from batteryland.db.database import Database
from batteryland.db.documents.store import SQLiteDocumentStore
from batteryland.experiments.training.gateway import PROVIDER_COMMIT
from batteryland.experiments.training.runs import StartCommand, TrainingRunService

SECRET = "local-validation-secret"
CONFIG = """mate:
  seed: 7
  device: auto
  experiment: custom
datafactory:
  type: BatteryLandBatteryLifeDatasetFactory
  params:
    dataset: custom
"""
XQ_CONFIG = CONFIG.replace("BatteryLandBatteryLifeDatasetFactory", "BatteryLifeXQDateset")
COMPONENTS = [
    {
        "scope": "datafactory",
        "type": "batterylandbatterylifedatasetfactory",
        "source_hash": "adapter-hash",
    }
]


class GatewayStub:
    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.runtime = settings.data_dir / "plugins"
        self.prepared_config = None

    def identity(self):
        return PROVIDER_COMMIT

    def validate_structure(self, config):
        return {"valid": True, "components": COMPONENTS}

    def components(self):
        return COMPONENTS

    def prepare(self, materialized):
        self.prepared_config = materialized["snapshot"]["native_config"]
        path = Path(materialized["splits"]["split"]["path"])
        assert self.prepared_config["datafactory"]["params"]["split_file"] == str(path)
        assert path.read_text(encoding="utf-8") == (
            '{"dataset": "custom", "train": ["a.pkl"], "val": ["b.pkl"], "test": ["c.pkl"]}'
        )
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
        }

    def spawn(self, prepared):
        return {
            "experiment_id": prepared["experiment_id"],
            "intent_id": prepared["intent_id"],
        }


def create_service(tmp_path: Path, *, dataset: str = "custom", builtin: bool = False):
    root = tmp_path / "pool"
    root.mkdir()
    for name in ("a.pkl", "b.pkl", "c.pkl"):
        (root / name).write_bytes(name.encode())
    settings = Settings(
        data_dir=tmp_path / "platform",
        source_roots={"pool": root},
        validation_secret=SECRET,
    )
    database = Database(settings.data_dir / "platform.sqlite")
    database.initialize()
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
    return TrainingRunService(settings, gateway, splits), gateway, split


def test_custom_split_validation_signs_execution_supported_inputs(tmp_path: Path):
    service, _, split = create_service(tmp_path)

    result = service.validate(CONFIG, split["id"], split["version"])

    assert result["execution_supported"] is True
    assert result["limitations"] == []
    assert result["receipt"]["execution_supported"] is True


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


def test_xq_factory_refuses_a_custom_split_for_validation_and_submission(tmp_path: Path):
    service, _, split = create_service(tmp_path)

    result = service.validate(XQ_CONFIG, split["id"], split["version"])

    assert result["execution_supported"] is False
    assert result["limitations"] == ["xq_dataset_factory_requires_builtin_split"]
    assert result["receipt"]["execution_supported"] is False
    with pytest.raises(DomainError) as error:
        service.start(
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
    assert error.value.symbol == "unsupported_capability"
    assert "BatteryLand custom splits" in error.value.message


def test_xq_factory_accepts_the_exact_builtin_split(tmp_path: Path):
    service, _, split = create_service(tmp_path, dataset="demo", builtin=True)
    config = XQ_CONFIG.replace("dataset: custom", "dataset: demo")

    result = service.validate(config, split["id"], split["version"])

    assert result["execution_supported"] is True
    assert result["limitations"] == []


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

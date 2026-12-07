"""The seeded BatteryLifeDatasetFactory uses the platform split file and keeps provider defaults."""

import importlib.util
import json
import sys
import tempfile
import types
from pathlib import Path

import pytest

SEED = (
    Path(__file__).resolve().parents[2]
    / "src/batteryland/providers/deeplatform/runtime_seed/components/datafactory/"
    "batterylife_custom.py"
)


class FakeProviderFactory:
    def __init__(
        self,
        dataset,
        eval_cycle_max,
        eval_cycle_min,
        root_path,
        seq_len,
        charge_discharge_len,
        early_cycle_threshold,
        weighted_loss,
        batch_size,
        num_workers=8,
    ):
        self.base_call = {
            "dataset": dataset,
            "eval_cycle_max": eval_cycle_max,
            "eval_cycle_min": eval_cycle_min,
            "root_path": root_path,
            "seq_len": seq_len,
            "charge_discharge_len": charge_discharge_len,
            "early_cycle_threshold": early_cycle_threshold,
            "weighted_loss": weighted_loss,
            "batch_size": batch_size,
            "num_workers": num_workers,
        }
        self.flag = None
        self.files = []
        self.unseen_seen_record = None
        self.train_files, self.val_files, self.test_files = self.get_split_files(dataset)

    def get_split_files(self, dataset):
        return ["provider-train.pkl"], ["provider-val.pkl"], ["provider-test.pkl"]

    def read_data(self):
        labels = self.unseen_seen_record or {}
        unknown = [name for name in self.files if name not in labels]
        if unknown:
            raise KeyError(unknown[0])
        ids = [1 if labels[name] == "seen" else 0 for name in self.files]
        return [None] * 7 + [ids, list(self.files)]


class FakeRegistry:
    def __init__(self, provider_class):
        self._store = {"batterylifedatasetfactory": provider_class}


class FakeHub:
    def __init__(self, provider_class):
        self.registry = FakeRegistry(provider_class)

    def get(self, name):
        return self.registry if name == "datafactory" else None


def load_seed(monkeypatch):
    provider_module = types.ModuleType("components.datafactory.BatteryLifeDataset")
    life_dir = Path(tempfile.mkdtemp())
    (life_dir / "life_classes.json").write_text("{}", encoding="utf-8")
    provider_module.__file__ = str(life_dir / "BatteryLifeDataset.py")
    provider_class = type(
        "BatteryLifeDatasetFactory",
        (FakeProviderFactory,),
        {"__module__": provider_module.__name__},
    )
    provider_module.BatteryLifeDatasetFactory = provider_class

    components = types.ModuleType("components")
    components.__path__ = []
    datafactory = types.ModuleType("components.datafactory")
    datafactory.__path__ = []
    datafactory.BatteryLifeDataset = provider_module
    core = types.ModuleType("core")
    core.__path__ = []
    register = types.ModuleType("core.register")
    register.__path__ = []
    hub = FakeHub(provider_class)
    registryhub = types.ModuleType("core.register.registryhub")
    registryhub.R = hub
    utils = types.ModuleType("utils")
    utils.__path__ = []
    augmentation = types.ModuleType("utils.augmentation")

    class FakeBatchAugmentation:
        pass

    augmentation.BatchAugmentation_battery_revised = FakeBatchAugmentation

    for name, module in {
        "components": components,
        "components.datafactory": datafactory,
        "components.datafactory.BatteryLifeDataset": provider_module,
        "core": core,
        "core.register": register,
        "core.register.registryhub": registryhub,
        "utils": utils,
        "utils.augmentation": augmentation,
    }.items():
        monkeypatch.setitem(sys.modules, name, module)

    spec = importlib.util.spec_from_file_location("batterylife_seed_under_test", SEED)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, "batterylife_seed_under_test", module)
    spec.loader.exec_module(module)
    return module, hub


def split_file(tmp_path: Path, dataset: str, partitions) -> Path:
    path = tmp_path / "split.json"
    path.write_text(
        json.dumps(
            {
                "dataset": dataset,
                **{partition: list(names) for partition, names in partitions.items()},
            }
        ),
        encoding="utf-8",
    )
    return path


def factory_arguments(path: Path | None = None) -> dict:
    arguments = {
        "dataset": "custom",
        "eval_cycle_max": 100,
        "eval_cycle_min": 1,
        "root_path": "datasets/batteryLife",
        "seq_len": 1,
        "charge_discharge_len": 300,
        "early_cycle_threshold": 100,
        "weighted_loss": False,
        "batch_size": 16,
        "num_workers": 0,
    }
    if path is not None:
        arguments["split_file"] = str(path)
    return arguments


def test_seed_replaces_the_provider_registration(monkeypatch):
    _, hub = load_seed(monkeypatch)

    factory = hub.registry._store["batterylifedatasetfactory"]

    assert factory.__name__ == "_BatteryLifeDatasetFactory"
    assert factory.__bases__[0].__name__ == "BatteryLifeDatasetFactory"


def test_seed_registers_a_factory_that_honours_the_split_file(monkeypatch, tmp_path: Path):
    path = split_file(tmp_path, "custom", {"train": ["a.pkl"], "val": ["b.pkl"], "test": ["c.pkl"]})
    _, hub = load_seed(monkeypatch)
    factory = hub.registry._store["batterylifedatasetfactory"]

    instance = factory(**factory_arguments(path))

    assert instance.train_files == ["a.pkl"]
    assert instance.val_files == ["b.pkl"]
    assert instance.test_files == ["c.pkl"]
    assert instance.split_file == path.resolve()


def test_seed_keeps_provider_behaviour_without_a_split_file(monkeypatch):
    _, hub = load_seed(monkeypatch)
    factory = hub.registry._store["batterylifedatasetfactory"]

    instance = factory(**factory_arguments())

    assert instance.train_files == ["provider-train.pkl"]
    assert instance.val_files == ["provider-val.pkl"]
    assert instance.test_files == ["provider-test.pkl"]
    assert instance.split_file is None


def test_seed_rejects_a_split_file_for_another_dataset(monkeypatch, tmp_path: Path):
    path = split_file(
        tmp_path, "another", {"train": ["a.pkl"], "val": ["b.pkl"], "test": ["c.pkl"]}
    )
    _, hub = load_seed(monkeypatch)
    factory = hub.registry._store["batterylifedatasetfactory"]

    with pytest.raises(ValueError, match="does not match the split file"):
        factory(**factory_arguments(path))


def test_seed_rejects_a_missing_split_file(monkeypatch, tmp_path: Path):
    _, hub = load_seed(monkeypatch)
    factory = hub.registry._store["batterylifedatasetfactory"]

    with pytest.raises(ValueError, match="split file is missing"):
        factory(**factory_arguments(tmp_path / "missing.json"))


def test_seed_tolerates_test_batteries_without_a_seen_unseen_label(monkeypatch):
    _, hub = load_seed(monkeypatch)
    factory = hub.registry._store["batterylifedatasetfactory"]
    instance = factory(**factory_arguments())
    original = {"known.pkl": "seen"}
    instance.flag = "test"
    instance.files = ["known.pkl", "unknown.pkl"]
    instance.unseen_seen_record = original

    data = instance.read_data()

    assert data[7] == [1, -1]
    assert instance.unseen_seen_record is original

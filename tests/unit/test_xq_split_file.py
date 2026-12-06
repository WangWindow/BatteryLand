"""The seeded BatteryLifeXQDateset uses the platform split file and keeps provider defaults."""

import importlib.util
import json
import sys
import types
from pathlib import Path

import pytest

SEED = (
    Path(__file__).resolve().parents[2]
    / "src/batteryland/providers/deeplatform/runtime_seed/components/datafactory/"
    "batteryland_xq_raw_root.py"
)


class FakeProviderFactory:
    OBSERVATION_VERSION = "obs-v1"

    def __init__(
        self,
        dataset,
        batch_size=16,
        num_workers=0,
        early_cycle_threshold=100,
        root_path="datasets/batteryLife",
        cache_dir="/cache",
        weighted_loss=False,
        log_eol=False,
    ):
        self.base_call = {
            "dataset": dataset,
            "batch_size": batch_size,
            "num_workers": num_workers,
            "early_cycle_threshold": early_cycle_threshold,
            "root_path": root_path,
            "cache_dir": cache_dir,
            "weighted_loss": weighted_loss,
            "log_eol": log_eol,
        }


class FakeRegistry:
    def __init__(self, provider_class):
        self._store = {"batterylifexqdateset": provider_class}


class FakeHub:
    def __init__(self, provider_class):
        self.registry = FakeRegistry(provider_class)

    def get(self, name):
        return self.registry if name == "datafactory" else None


def load_seed(monkeypatch, tmp_path: Path, raw_root: Path):
    provider_module = types.ModuleType("components.datafactory.BatteryLifeXQDateset")
    provider_module.__file__ = str(tmp_path / "BatteryLifeXQDateset.py")
    (tmp_path / "life_classes.json").write_text("{}", encoding="utf-8")
    provider_class = type(
        "BatteryLifeXQDateset", (FakeProviderFactory,), {"__module__": provider_module.__name__}
    )
    provider_module.BatteryLifeXQDateset = provider_class
    provider_module.RAW_ROOT = Path("/provider-unset")
    provider_module.OBSERVATION_VERSION = "obs-v1"
    provider_module._key = lambda items: "key"
    provider_module._merge_json = lambda directory, skip=None: {}

    components = types.ModuleType("components")
    components.__path__ = []
    datafactory = types.ModuleType("components.datafactory")
    datafactory.__path__ = []
    datafactory.BatteryLifeXQDateset = provider_module
    core = types.ModuleType("core")
    core.__path__ = []
    register = types.ModuleType("core.register")
    register.__path__ = []
    hub = FakeHub(provider_class)
    registryhub = types.ModuleType("core.register.registryhub")
    registryhub.R = hub

    for name, module in {
        "components": components,
        "components.datafactory": datafactory,
        "core": core,
        "core.register": register,
        "core.register.registryhub": registryhub,
    }.items():
        monkeypatch.setitem(sys.modules, name, module)

    monkeypatch.setenv("BATTERYLAND_XQ_RAW_ROOT", str(raw_root))
    spec = importlib.util.spec_from_file_location("xq_seed_under_test", SEED)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    monkeypatch.setitem(sys.modules, "xq_seed_under_test", module)
    spec.loader.exec_module(module)
    return module, hub


def write_pool(raw_root: Path, names) -> None:
    cells = raw_root / "cells"
    cells.mkdir(parents=True)
    for name in names:
        (cells / name).write_bytes(b"")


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


def test_seed_registers_a_factory_that_honours_the_split_file(monkeypatch, tmp_path: Path):
    raw_root = tmp_path / "raw"
    write_pool(raw_root, ("a.pkl", "b.pkl", "c.pkl"))
    path = split_file(tmp_path, "custom", {"train": ["a.pkl"], "val": ["b.pkl"], "test": ["c.pkl"]})
    _, hub = load_seed(monkeypatch, tmp_path, raw_root)
    factory = hub.registry._store["batterylifexqdateset"]

    instance = factory(
        "custom",
        split_file=str(path),
        root_path=str(tmp_path / "workspace"),
        cache_dir=str(tmp_path / "cache"),
    )

    assert instance.splits == {
        "train": ["a.pkl"],
        "val": ["b.pkl"],
        "test": ["c.pkl"],
    }
    assert set(instance.paths) == {"a.pkl", "b.pkl", "c.pkl"}
    assert instance.cache == (tmp_path / "cache").resolve() / "obs-v1"
    assert not hasattr(instance, "base_call")


def test_seed_keeps_provider_behaviour_without_a_split_file(monkeypatch, tmp_path: Path):
    raw_root = tmp_path / "raw"
    raw_root.mkdir()
    _, hub = load_seed(monkeypatch, tmp_path, raw_root)
    factory = hub.registry._store["batterylifexqdateset"]

    instance = factory("MIX_large", batch_size=4, num_workers=1, log_eol=True)

    assert instance.base_call == {
        "dataset": "MIX_large",
        "batch_size": 4,
        "num_workers": 1,
        "early_cycle_threshold": 100,
        "root_path": "datasets/batteryLife",
        "cache_dir": "/data/BatteryLife_Cache/deeplatform_xq",
        "weighted_loss": False,
        "log_eol": True,
    }


def test_seed_rejects_split_members_missing_from_the_staged_pool(monkeypatch, tmp_path: Path):
    raw_root = tmp_path / "raw"
    write_pool(raw_root, ("a.pkl",))
    path = split_file(tmp_path, "custom", {"train": ["a.pkl"], "val": ["missing.pkl"], "test": []})
    _, hub = load_seed(monkeypatch, tmp_path, raw_root)
    factory = hub.registry._store["batterylifexqdateset"]

    with pytest.raises(FileNotFoundError, match="missing from the staged pool"):
        factory("custom", split_file=str(path), root_path=str(tmp_path / "workspace"))


def test_seed_rejects_a_split_file_for_another_dataset(monkeypatch, tmp_path: Path):
    raw_root = tmp_path / "raw"
    write_pool(raw_root, ("a.pkl", "b.pkl", "c.pkl"))
    path = split_file(
        tmp_path, "another", {"train": ["a.pkl"], "val": ["b.pkl"], "test": ["c.pkl"]}
    )
    _, hub = load_seed(monkeypatch, tmp_path, raw_root)
    factory = hub.registry._store["batterylifexqdateset"]

    with pytest.raises(ValueError, match="does not match the split file"):
        factory("custom", split_file=str(path), root_path=str(tmp_path / "workspace"))

"""Test helpers for creating immutable registered datasets and splits."""

from __future__ import annotations

import pickle
from copy import deepcopy
from pathlib import Path
from types import ModuleType
from typing import Any

import yaml

from batteryland.bundles.host import PACKAGED_FIRST_PARTY_ROOT
from batteryland.bundles.loader import load_module
from batteryland.common.storage import LocalSourceFiles
from batteryland.config import Settings
from batteryland.datasets.assets.service import ResourceService
from batteryland.datasets.splits.service import SplitService
from batteryland.db.documents.store import SQLiteDocumentStore
from batteryland.providers.deeplatform.data_formats import DeeplatformDataFormats
from tests.app_support import open_database

_PACKAGED_EXPORT_SERVICE: ModuleType | None = None


def load_packaged_export_service() -> ModuleType:
    """Load the packaged ONNX export service once for behaviour-level tests.

    The application shim is import-safe and deliberately exposes no bundle
    functions, so tests that pin implementation details load the shipped module
    explicitly through this helper.
    """
    global _PACKAGED_EXPORT_SERVICE
    if _PACKAGED_EXPORT_SERVICE is None:
        _PACKAGED_EXPORT_SERVICE = load_module(
            PACKAGED_FIRST_PARTY_ROOT / "onnx_export" / "1.0.0" / "backend" / "service.py",
            root=PACKAGED_FIRST_PARTY_ROOT,
        )
    return _PACKAGED_EXPORT_SERVICE


def data_formats(settings: Settings) -> DeeplatformDataFormats:
    """Build the provider's data-format capability for dataset unit tests."""
    return DeeplatformDataFormats(settings.provider_root)


def train_config(
    *,
    seed: int | None = None,
    device: str = "auto",
    experiment: str | None = None,
    epochs: int | None = None,
    dataset: str = "demo",
    factory: str = "BatteryLifeDatasetFactory",
    task: str | dict[str, Any] | None = None,
    model: dict[str, Any] | None = None,
) -> str:
    """Render the mate/datafactory training YAML shared by training API tests."""
    mate: dict[str, Any] = {"device": device}
    if seed is not None:
        mate = {"seed": seed, **mate}
    if experiment is not None:
        mate["experiment"] = experiment
    if epochs is not None:
        mate["epochs"] = epochs
    document: dict[str, Any] = {"mate": mate}
    if task is not None:
        document["task"] = {"type": task} if isinstance(task, str) else task
    document["datafactory"] = {"type": factory, "params": {"dataset": dataset}}
    if model is not None:
        document["model"] = model
    return yaml.safe_dump(document, allow_unicode=True, sort_keys=False)


def register_split(
    settings: Settings,
    name: str,
    file_names: tuple[str, ...],
    partitions: dict[str, tuple[str, ...]],
    *,
    root_alias: str | None = None,
) -> dict[str, Any]:
    """Register file metadata and persist a split the same way the API consumes it."""
    if not file_names:
        raise ValueError("Test splits need files in train, val and test")
    alias, root = _find_root(settings.source_roots, file_names, root_alias)
    root.mkdir(parents=True, exist_ok=True)
    for name_on_disk in file_names:
        matches = sorted(root.rglob(name_on_disk))
        if not matches:
            (root / name_on_disk).write_bytes(name_on_disk.encode())

    database = open_database(settings.data_dir / "platform.sqlite")
    try:
        resources = ResourceService(database.unit_of_work, LocalSourceFiles(settings.source_roots))
        source = resources.create_source(name, alias)
        records = []
        for file_name in file_names:
            paths = sorted(
                path for path in root.rglob(file_name) if path.is_file() and path.name == file_name
            )
            selected_path = paths[0] if paths else root / file_name
            records.append(
                {
                    "file_name": file_name,
                    "relative_key": selected_path.relative_to(root).as_posix(),
                }
            )
        resources.import_batteries(source["id"], records)
        batteries = resources.list_batteries({"source_id": source["id"]}, 1, len(file_names))[
            "items"
        ]
        battery_ids = {item["file_name"]: item["id"] for item in batteries}
        revision = resources.list_sources(1, 200)["items"][0]["revision"]
        split_service = SplitService(
            database.unit_of_work, SQLiteDocumentStore(database.unit_of_work)
        )
        split = split_service.create(
            {
                "name": name,
                "source_selections": [
                    {
                        "source_id": source["id"],
                        "expected_revision": revision,
                        "battery_ids": list(battery_ids.values()),
                    }
                ],
                "method": "manual",
                "partitions": {
                    partition: [battery_ids[file_name] for file_name in partitions[partition]]
                    for partition in ("train", "val", "test")
                },
            }
        )
        return {"source": source, "batteries": battery_ids, "split": split}
    finally:
        database.engine.dispose()


def calce_config() -> dict[str, Any]:
    """The retired CALCE single-epoch acceptance config, kept as a test fixture.

    DeepPlatform removed ``configs/calce_seed2021.yaml``; the acceptance tests still
    need a small, CPU-or-GPU trainable BatteryLifeDatasetFactory configuration.
    """
    return deepcopy(
        {
            "mate": {
                "seed": 2021,
                "device": "cuda:0",
                "experiment": "CALCE_CPMLP_seed2021",
                "epochs": 100,
            },
            "task": {"type": "BatteryLifeRun"},
            "runtime": {
                "type": "accelerator",
                "name": "accelerator",
                "params": {"device": "@device"},
            },
            "datafactory": {
                "type": "BatteryLifeDatasetFactory",
                "params": {
                    "dataset": "CALCE",
                    "batch_size": 16,
                    "num_workers": 8,
                    "root_path": "datasets/batteryLife",
                    "seq_len": 1,
                    "eval_cycle_min": 1,
                    "eval_cycle_max": 100,
                    "charge_discharge_len": 300,
                    "early_cycle_threshold": 100,
                    "weighted_loss": False,
                },
            },
            "model": {
                "type": "CPMLP",
                "name": "model",
                "params": {
                    "d_ff": 256,
                    "d_model": 128,
                    "charge_discharge_length": 300,
                    "early_cycle_threshold": 100,
                    "dropout": 0,
                    "e_layers": 4,
                    "d_layers": 2,
                },
            },
            "optimizers": {
                "type": "adamBuilder",
                "name": "optimizer",
                "params": {"model": "@model", "lr": 1.0e-4},
            },
            "schedulers": {
                "type": "oneCycleLRBuilder",
                "name": "scheduler",
                "params": {"train_epochs": "@epochs", "max_lr": 1.0e-4},
            },
            "loss": {"type": "mse"},
            "metric": [
                {"type": "mape"},
                {"type": "accuracy", "name": "acc15", "params": {"k": 0.15}},
                {"type": "accuracy", "name": "acc10", "params": {"k": 0.10}},
                {"type": "rmse"},
                {"type": "mae"},
            ],
            "validate": {
                "type": "batteryLifeValidate",
                "params": {
                    "used_metric": {
                        "mape": "@mape",
                        "acc15": "@acc15",
                        "acc10": "@acc10",
                        "rmse": "@rmse",
                        "mae": "@mae",
                    }
                },
            },
            "others": [
                {
                    "type": "earlystop",
                    "name": "early_stop",
                    "params": {
                        "enable": True,
                        "patience": 5,
                        "least_epoch": 5,
                        "monitor": "mape",
                        "which_is_better": "less",
                    },
                }
            ],
        }
    )


def write_battery_cell(
    path: Path, *, cycles: list[dict[str, Any]] | None = None, **metadata: Any
) -> Path:
    """Write a small trusted BatteryLife-shaped pickle for analysis tests."""
    if cycles is None:
        cycles = [example_cycle(1), example_cycle(3)]
    data: dict[str, Any] = {"cycle_data": cycles, **metadata}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(pickle.dumps(data))
    return path


def example_cycle(number: int, *, points: int = 120, sign: float = 1.0) -> dict[str, Any]:
    """Return one plausible charge/discharge cycle with the legacy field names."""
    step = 0.002
    voltages = [3.0 + step * index for index in range(points)]
    if sign < 0:
        voltages = list(reversed(voltages))
    capacity = [0.002 * index for index in range(points)]
    return {
        "cycle_number": number,
        "time_in_s": [60.0 * index for index in range(points)],
        "voltage_in_V": voltages,
        "current_in_A": [sign * 1.0 for _ in range(points)],
        "discharge_capacity_in_Ah": capacity,
        "charge_capacity_in_Ah": capacity,
        "temperature_in_C": [25.0 + 0.01 * index for index in range(points)],
    }


def _find_root(
    roots: dict[str, Path], file_names: tuple[str, ...], requested_alias: str | None
) -> tuple[str, Path]:
    candidates = (
        [(requested_alias, roots.get(requested_alias))]
        if requested_alias is not None
        else sorted(roots.items())
    )
    for alias, root in candidates:
        if alias is None or root is None:
            continue
        if all(
            any(path.is_file() and path.name == name for path in root.rglob(name))
            for name in file_names
        ):
            return alias, root
    if requested_alias is not None:
        root = roots.get(requested_alias)
        if root is None:
            raise ValueError(f"Unknown source root alias {requested_alias!r}")
        root.mkdir(parents=True, exist_ok=True)
        return requested_alias, root
    if len(roots) != 1:
        raise ValueError("Unable to identify a single source root for test files")
    alias, root = next(iter(roots.items()))
    root.mkdir(parents=True, exist_ok=True)
    return alias, root

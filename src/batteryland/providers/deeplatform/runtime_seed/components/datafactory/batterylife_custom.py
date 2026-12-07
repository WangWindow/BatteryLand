"""Teach DeepPlatform's BatteryLifeDatasetFactory to read the run's split file.

The provider factory takes its split from the built-in record and requires every
test file to carry a seen/unseen label.  This seed registers a subclass under the
provider's own type name after autodiscovery has registered the original, so the
component catalog still lists exactly one DeepPlatform component.  Without a
``split_file`` parameter the provider behaviour is unchanged.
"""

import json
import sys
from pathlib import Path
from typing import Any, cast

from components.datafactory.BatteryLifeDataset import BatteryLifeDatasetFactory
from core.register.registryhub import R
from utils.augmentation import BatchAugmentation_battery_revised

BatteryLifeDatasetFactory = cast(Any, BatteryLifeDatasetFactory)


def _life_classes_path() -> Path:
    """Use the provider module's file when the seed runs beside it."""
    provider = sys.modules.get("components.datafactory.BatteryLifeDataset")
    module_file = getattr(provider, "__file__", None)
    if isinstance(module_file, str) and module_file:
        candidate = Path(module_file).with_name("life_classes.json")
        if candidate.is_file():
            return candidate
    return Path(__file__).with_name("life_classes.json")


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate split key: {key}")
        result[key] = value
    return result


class _BatteryLifeDatasetFactory(BatteryLifeDatasetFactory):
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
        split_file=None,
    ):
        self.split_file = Path(split_file).resolve() if split_file else None
        if self.split_file is None:
            super().__init__(
                dataset,
                eval_cycle_max,
                eval_cycle_min,
                root_path,
                seq_len,
                charge_discharge_len,
                early_cycle_threshold,
                weighted_loss,
                batch_size,
                num_workers,
            )
            return
        # A managed split points at a shared, read-only workspace.  The platform
        # (workspace.ensure_workspace) stages its ``data/<battery>.pkl`` member
        # links, the label folders and the merged seen/unseen file once; a runner
        # launched directly must stage the same layout before construction.  Never
        # write into that tree here because experiments reuse the same workspace.
        self.label_scaler = None
        self.raw_labels = None
        self.weights = None
        self.life_class_scaler = None
        self.scaled_life_classes = None
        self.total_filenames = None
        self.total_seen_unseen_IDs = None
        self.total_cj_aug_charge_discharge_curves = None
        self.total_dataset_ids = None
        self.class_labels = None
        self.unique_labels = None
        self.total_labels = None
        self.total_curve_attn_masks = None
        self.total_charge_discharge_curves = None
        self.unseen_seen_record = None
        self.files = None
        self.flag = None
        self.weighted_loss = weighted_loss
        self.dataset = dataset
        self.eval_cycle_min = eval_cycle_min
        self.eval_cycle_max = eval_cycle_max
        self.root_path = root_path
        self.seq_len = seq_len
        self.charge_discharge_len = charge_discharge_len
        self.early_cycle_threshold = early_cycle_threshold
        self.need_keys = [
            "current_in_A",
            "voltage_in_V",
            "charge_capacity_in_Ah",
            "discharge_capacity_in_Ah",
            "time_in_s",
        ]
        with _life_classes_path().open(encoding="utf-8") as fp:
            self.life_classes = json.load(fp)
        self.KDE_samples = []
        self.aug_helper = BatchAugmentation_battery_revised()
        self.train_files, self.val_files, self.test_files = self.get_split_files(dataset)
        self.batch_size = batch_size
        self.num_workers = num_workers
        self.all_file_life_labels = {}
        labels_folder = Path(root_path) / "Life labels"
        for path in sorted(labels_folder.glob("*.json")):
            with path.open(encoding="utf-8") as fp:
                self.all_file_life_labels.update(json.load(fp))

    def get_split_files(self, dataset):
        if self.split_file is None:
            return super().get_split_files(dataset)
        if not self.split_file.is_file():
            raise ValueError(f"BatteryLifeDatasetFactory split file is missing: {self.split_file}")
        with self.split_file.open(encoding="utf-8") as stream:
            split = json.load(stream, object_pairs_hook=_unique_object)
        if not isinstance(split, dict) or set(split) != {"dataset", "train", "val", "test"}:
            raise ValueError("Split file must contain dataset, train, val and test")
        if split["dataset"] != dataset:
            raise ValueError("Config dataset does not match the split file")
        seen = set()
        for partition in ("train", "val", "test"):
            members = split[partition]
            if not isinstance(members, list) or any(
                not isinstance(name, str) or not name.strip() for name in members
            ):
                raise ValueError(f"Split {partition} must contain file names")
            if len(members) != len(set(members)) or seen.intersection(members):
                raise ValueError("Split members must be unique across all partitions")
            seen.update(members)
        return split["train"], split["val"], split["test"]

    def read_data(self):
        unknown_test_files = set()
        original_labels = self.unseen_seen_record
        if self.flag == "test" and isinstance(original_labels, dict):
            unknown_test_files = set(self.files) - original_labels.keys()
            if unknown_test_files:
                # The upstream reader requires a label; exclude missing labels from both subgroups below.
                self.unseen_seen_record = original_labels | {
                    file_name: "seen" for file_name in unknown_test_files
                }

        try:
            data = super().read_data()
        finally:
            self.unseen_seen_record = original_labels

        if unknown_test_files:
            seen_unseen_ids = data[7]
            file_names = data[8]
            for index, file_name in enumerate(file_names):
                if file_name in unknown_test_files:
                    seen_unseen_ids[index] = -1
        return data


# The provider registered the unpatched class at import time; replace that entry
# so both the runtime and the component catalog see the split_file parameter
# under DeepPlatform's own type name.
_registry = R.get("datafactory")
if _registry is not None and "batterylifedatasetfactory" in _registry._store:
    _registry._store["batterylifedatasetfactory"] = _BatteryLifeDatasetFactory

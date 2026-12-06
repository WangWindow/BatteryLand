"""Point BatteryLifeXQDateset at the experiment-managed pool and split file."""

from __future__ import annotations

import json
import os
from pathlib import Path

from components.datafactory import BatteryLifeXQDateset as _factory
from core.register.registryhub import R

_root = os.environ.get("BATTERYLAND_XQ_RAW_ROOT")
if _root:
    _factory.RAW_ROOT = Path(_root)

_key = getattr(_factory, "_key", None)
if callable(_key):

    def _stable_key(items):
        """Resolve staged battery links so cache keys survive per-experiment workspaces."""
        assert _key is not None
        return _key(
            [
                str(Path(item).resolve())
                if isinstance(item, str) and item.endswith(".pkl")
                else item
                for item in items
            ]
        )

    vars(_factory)["_key"] = _stable_key


def _unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate split key: {key}")
        result[key] = value
    return result


def _read_split(path: Path, dataset: str) -> dict[str, list[str]]:
    """Read the split file the platform stages, with the BatteryLand adapter's rules."""
    if not path.is_file():
        raise ValueError(f"BatteryLifeXQDateset split file is missing: {path}")
    with path.open(encoding="utf-8") as stream:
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
    return {partition: split[partition] for partition in ("train", "val", "test")}


class _BatteryLifeXQDateset(_factory.BatteryLifeXQDateset):
    """Provider factory that uses the platform-managed split when one is supplied."""

    def __init__(
        self,
        dataset,
        batch_size=16,
        num_workers=0,
        early_cycle_threshold=100,
        root_path="datasets/batteryLife",
        cache_dir="/data/BatteryLife_Cache/deeplatform_xq",
        weighted_loss=False,
        log_eol=False,
        split_file=None,
    ):
        if split_file is None:
            super().__init__(
                dataset,
                batch_size,
                num_workers,
                early_cycle_threshold,
                root_path,
                cache_dir,
                weighted_loss,
                log_eol,
            )
            return
        if early_cycle_threshold < 6 or batch_size < 1 or num_workers < 0:
            raise ValueError(
                "At least six cycles, a positive batch size and nonnegative num_workers are required"
            )
        self.early_cycle_threshold = early_cycle_threshold
        self.batch_size, self.workers, self.weighted_loss = batch_size, num_workers, weighted_loss
        self.log_eol = log_eol
        self.cache = Path(cache_dir).resolve() / _factory.OBSERVATION_VERSION
        self.splits = _read_split(Path(split_file).resolve(), dataset)
        root = Path(root_path)
        self.labels = _factory._merge_json(root / "Life labels")
        self.seen = _factory._merge_json(
            root / "seen_unseen_labels", skip="all_seen_unseen_labels.json"
        )
        self.classes = json.loads(
            Path(_factory.__file__).with_name("life_classes.json").read_text()
        )
        self.paths = {}
        # The staged pool holds exactly the split's members; index those raw files.
        wanted = set().union(*self.splits.values())
        for path in _factory.RAW_ROOT.glob("*/*.pkl"):
            if path.name in wanted:
                previous = self.paths.get(path.name)
                if previous is None or path.stat().st_mtime > previous.stat().st_mtime:
                    self.paths[path.name] = path
        missing = sorted(wanted - set(self.paths))
        if missing:
            raise FileNotFoundError(
                "BatteryLifeXQDateset split members missing from the staged pool "
                f"{_factory.RAW_ROOT}: {missing}"
            )


# The provider registered the unpatched class at import time; replace that entry
# so both the runtime and the component catalog see the split_file parameter.
_registry = R.get("datafactory")
if _registry is not None and "batterylifexqdateset" in _registry._store:
    _registry._store["batterylifexqdateset"] = _BatteryLifeXQDateset

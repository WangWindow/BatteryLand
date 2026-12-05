"""One evaluation of the BatteryLand data-factory and split rules.

Validation, submission and execution preparation all ask this module the same
question.  It returns limitation codes for the validation response and a
``Decision.rejection()`` that reproduces the execution-time errors, so the rules
exist in exactly one place.
"""

import json
from dataclasses import dataclass
from pathlib import Path

from batteryland.common.errors import DomainError
from batteryland.db.contracts import Record

BUILTIN_BATTERY_FACTORY = "batterylifedatasetfactory"
CUSTOM_BATTERY_FACTORY = "batterylandbatterylifedatasetfactory"
XQ_BATTERY_FACTORY = "batterylifexqdateset"
BATTERY_FACTORIES = frozenset({BUILTIN_BATTERY_FACTORY, CUSTOM_BATTERY_FACTORY, XQ_BATTERY_FACTORY})

CUSTOM_SPLIT_REQUIRES_ADAPTER = "custom_split_requires_batterylife_adapter"
EMPTY_TRAINING_PARTITION = "empty_training_partition"
XQ_REQUIRES_BUILTIN_SPLIT = "xq_dataset_factory_requires_builtin_split"
PARTITIONS = ("train", "val", "test")


def factories(config: Record) -> list[Record]:
    value = config.get("datafactory", [])
    if isinstance(value, dict):
        return [value]
    if isinstance(value, list) and all(isinstance(item, dict) for item in value):
        return value
    if value == []:
        return []
    raise DomainError("invalid_input", "Data factories must be an object or a list of objects")


def battery_factory(config: Record) -> Record | None:
    matches = [
        item
        for item in factories(config)
        if str(item.get("type", "")).casefold() in BATTERY_FACTORIES
    ]
    if len(matches) > 1:
        raise DomainError("invalid_input", "Configure only one BatteryLife data factory")
    return matches[0] if matches else None


def configured_dataset(config: Record, factory: Record) -> str | None:
    parameters = factory.get("params", {})
    if not isinstance(parameters, dict):
        raise DomainError("invalid_input", "Factory params must be an object")
    name = parameters.get("dataset")
    if isinstance(name, str) and name.startswith("@"):
        name = config.get("mate", {}).get(name[1:])
    return name if isinstance(name, str) else None


def is_builtin_split(runtime_root: Path, split: Record) -> bool:
    folder = runtime_root / "datasets/batteryLife/data_split"
    try:
        return any(
            json.loads(path.read_text(encoding="utf-8")) == split for path in folder.glob("*.json")
        )
    except OSError, ValueError:
        return False


@dataclass(frozen=True, slots=True)
class SplitFacts:
    """Facts gathered by the caller before asking for a decision."""

    builtin: bool
    # Set only when preparing one experiment; its injected split file is allowed.
    managed_split_path: Path | None = None


@dataclass(frozen=True, slots=True)
class Decision:
    supported: bool
    limitations: tuple[str, ...]
    factory_type: str
    builtin_split: bool
    platform_managed_split: bool
    empty_partitions: bool

    def rejection(self) -> DomainError:
        """Return the execution-time error for an unsupported decision."""
        if XQ_REQUIRES_BUILTIN_SPLIT in self.limitations:
            return DomainError(
                "unsupported_capability",
                "BatteryLifeXQDateset does not yet support BatteryLand custom splits; "
                "select a provider built-in split instead",
            )
        if CUSTOM_SPLIT_REQUIRES_ADAPTER in self.limitations:
            message = (
                "Custom splits require BatteryLandBatteryLifeDatasetFactory"
                if self.factory_type == BUILTIN_BATTERY_FACTORY
                else "Custom BatteryLife splits require BatteryLandBatteryLifeDatasetFactory"
            )
            return DomainError("unsupported_capability", message)
        if EMPTY_TRAINING_PARTITION in self.limitations:
            return DomainError(
                "invalid_input",
                "BatteryLife training requires nonempty train, val and test groups",
            )
        return DomainError(
            "unsupported_capability", "Training components cannot execute this split"
        )


def _decision(
    *,
    supported: bool,
    limitations: tuple[str, ...],
    factory_type: str,
    builtin: bool,
    platform_managed: bool,
    empty: bool,
) -> Decision:
    return Decision(
        supported=supported,
        limitations=limitations,
        factory_type=factory_type,
        builtin_split=builtin,
        platform_managed_split=platform_managed,
        empty_partitions=empty,
    )


def evaluate(config: Record, split: Record, facts: SplitFacts) -> Decision:
    """Evaluate the factory and split rules once for every call site."""
    factory = battery_factory(config)
    builtin = facts.builtin
    if factory is None:
        if builtin:
            return _decision(
                supported=True,
                limitations=(),
                factory_type="",
                builtin=True,
                platform_managed=False,
                empty=False,
            )
        return _decision(
            supported=False,
            limitations=(CUSTOM_SPLIT_REQUIRES_ADAPTER,),
            factory_type="",
            builtin=False,
            platform_managed=False,
            empty=any(not split.get(partition) for partition in PARTITIONS),
        )

    parameters = factory.get("params", {})
    if not isinstance(parameters, dict):
        raise DomainError("invalid_input", "Factory params must be an object")
    if configured_dataset(config, factory) != split["dataset"]:
        raise DomainError("invalid_input", "Config dataset must match the split dataset")

    factory_type = str(factory.get("type", "")).casefold()
    split_file = parameters.get("split_file")
    empty = any(not split.get(partition) for partition in PARTITIONS)

    if factory_type == XQ_BATTERY_FACTORY and split_file is not None:
        raise DomainError("invalid_input", "BatteryLifeXQDateset does not support split_file")
    if (
        factory_type == CUSTOM_BATTERY_FACTORY
        and facts.managed_split_path is None
        and split_file is not None
    ):
        raise DomainError(
            "invalid_input", "split_file is assigned by the platform during execution"
        )

    if factory_type == CUSTOM_BATTERY_FACTORY:
        return _decision(
            supported=not empty,
            limitations=(EMPTY_TRAINING_PARTITION,) if empty else (),
            factory_type=factory_type,
            builtin=builtin,
            platform_managed=True,
            empty=empty,
        )
    if factory_type == XQ_BATTERY_FACTORY:
        if empty:
            return _decision(
                supported=False,
                limitations=(EMPTY_TRAINING_PARTITION,),
                factory_type=factory_type,
                builtin=builtin,
                platform_managed=False,
                empty=True,
            )
        if not builtin:
            return _decision(
                supported=False,
                limitations=(XQ_REQUIRES_BUILTIN_SPLIT,),
                factory_type=factory_type,
                builtin=False,
                platform_managed=False,
                empty=False,
            )
        return _decision(
            supported=True,
            limitations=(),
            factory_type=factory_type,
            builtin=True,
            platform_managed=False,
            empty=False,
        )

    if not builtin:
        return _decision(
            supported=False,
            limitations=(CUSTOM_SPLIT_REQUIRES_ADAPTER,),
            factory_type=factory_type,
            builtin=False,
            platform_managed=False,
            empty=empty,
        )
    if empty:
        return _decision(
            supported=False,
            limitations=(EMPTY_TRAINING_PARTITION,),
            factory_type=factory_type,
            builtin=True,
            platform_managed=False,
            empty=True,
        )
    return _decision(
        supported=True,
        limitations=(),
        factory_type=factory_type,
        builtin=True,
        platform_managed=False,
        empty=False,
    )

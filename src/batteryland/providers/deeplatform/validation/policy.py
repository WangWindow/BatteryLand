"""One evaluation of the BatteryLand data-factory and split rules.

Validation, submission and execution preparation all ask this module the same
question.  It returns limitation codes for the validation response and a
``Decision.rejection()`` that reproduces the execution-time errors, so the rules
exist in exactly one place.
"""

import json
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path

from batteryland.common.errors import DomainError
from batteryland.common.types import Record

BUILTIN_BATTERY_FACTORY = "batterylifedatasetfactory"
XQ_BATTERY_FACTORY = "batterylifexqdateset"
# The BatteryLand adapter is retired.  Configurations saved before the change
# keep working because they are rewritten to the provider's factory before
# validation and execution.
RETIRED_BATTERY_FACTORY = "batterylandbatterylifedatasetfactory"
RETIRED_BATTERY_FACTORY_NAME = "BatteryLifeDatasetFactory"
BATTERY_FACTORIES = frozenset({BUILTIN_BATTERY_FACTORY, XQ_BATTERY_FACTORY})

EMPTY_TRAINING_PARTITION = "empty_training_partition"
MANAGED_SPLIT_FACTORIES = frozenset({BUILTIN_BATTERY_FACTORY, XQ_BATTERY_FACTORY})
PARTITIONS = ("train", "val", "test")


def normalize_config(config: Record) -> Record:
    """Rewrite the retired BatteryLand factory name to DeepPlatform's factory."""
    for factory in factories(config):
        if str(factory.get("type", "")).casefold() == RETIRED_BATTERY_FACTORY:
            factory["type"] = RETIRED_BATTERY_FACTORY_NAME
    return config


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


def bind_managed_split(config: Record, split_file: Path) -> Record:
    """Return a copy of ``config`` whose managed battery factory reads ``split_file``.

    The framework builds the configured data factory before any task runs.  A
    managed factory takes its train, validation and test members from the
    platform's split file; without this binding it would fall back to the
    provider's built-in split and write into the workspace.
    """
    bound = deepcopy(config)
    factory = battery_factory(bound)
    if factory is not None and str(factory.get("type", "")).casefold() in MANAGED_SPLIT_FACTORIES:
        factory.setdefault("params", {})["split_file"] = str(Path(split_file).resolve())
    return bound


def normalize_claimed_versions(versions: list[str], components: list[Record]) -> list[str]:
    """Translate receipts issued for the retired factory to the provider component."""
    prefix = f"datafactory:{RETIRED_BATTERY_FACTORY}:"
    if not any(version.startswith(prefix) for version in versions):
        return versions
    replacement = next(
        (
            f"datafactory:{item['type']}:{item['source_hash']}"
            for item in components
            if item.get("scope") == "datafactory"
            and str(item.get("type", "")).casefold() == BUILTIN_BATTERY_FACTORY
            and item.get("source_hash")
        ),
        None,
    )
    if replacement is None:
        return versions
    return sorted({replacement if version.startswith(prefix) else version for version in versions})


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
            limitations=(),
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

    if (
        factory_type in MANAGED_SPLIT_FACTORIES
        and facts.managed_split_path is None
        and split_file is not None
    ):
        raise DomainError(
            "invalid_input", "split_file is assigned by the platform during execution"
        )

    if factory_type in MANAGED_SPLIT_FACTORIES:
        return _decision(
            supported=not empty,
            limitations=(EMPTY_TRAINING_PARTITION,) if empty else (),
            factory_type=factory_type,
            builtin=builtin,
            platform_managed=True,
            empty=empty,
        )

    if not builtin:
        return _decision(
            supported=False,
            limitations=(),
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

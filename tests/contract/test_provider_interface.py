"""The DeepPlatform plugin implements every member of the core contract."""

from __future__ import annotations

import inspect
from copy import deepcopy
from pathlib import Path
from typing import get_protocol_members

import pytest

from batteryland.app.config import Settings
from batteryland.providers.deeplatform.constants import BOUND_CHECKPOINT_PLACEHOLDER
from batteryland.providers.deeplatform.gateway import (
    PROVIDER_COMMIT,
    DeeplatformGateway,
    create_provider,
)
from batteryland.providers.interface import TrainingProvider
from batteryland.providers.records import TaskDescriptor

LEGACY = {
    "mate": {"device": "auto"},
    "datafactory": {"type": "BatteryLandBatteryLifeDatasetFactory", "params": {"dataset": "d"}},
    "task": {"type": "BatteryLifeRun"},
}
FINETUNE = {"mate": {"pretrain_path": "/user/weights"}, "task": {"type": "LPFT"}}


def _parameters(callable_value, *, drop_self: bool) -> list[tuple[str, object, bool]]:
    parameters = list(inspect.signature(callable_value).parameters.values())
    if drop_self and parameters and parameters[0].name in {"self", "cls"}:
        parameters = parameters[1:]
    return [
        (parameter.name, parameter.kind, parameter.default is inspect.Parameter.empty)
        for parameter in parameters
    ]


def test_plugin_is_the_configured_provider_and_a_training_provider(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "state")
    provider = create_provider(settings)

    assert isinstance(provider, DeeplatformGateway)
    assert isinstance(provider, TrainingProvider)
    assert provider.revision() == PROVIDER_COMMIT
    assert provider.facts().revision == PROVIDER_COMMIT
    assert provider.facts().name == "deeplatform"
    assert provider.export_script().is_file()
    assert isinstance(provider.runtime, Path)


def test_every_interface_method_is_present_with_the_same_arguments() -> None:
    members = get_protocol_members(TrainingProvider)
    assert "revision" in members and "prepare" in members and "task_for" in members
    missing = [name for name in members if not hasattr(DeeplatformGateway, name)]
    assert not missing, f"DeepPlatform plugin misses interface members: {sorted(missing)}"

    mismatched: list[str] = []
    for name in sorted(members):
        contract = getattr(TrainingProvider, name)
        implementation = inspect.getattr_static(DeeplatformGateway, name)
        if isinstance(contract, property):
            if not isinstance(implementation, property):
                mismatched.append(f"{name}: expected a property")
            continue
        if not callable(contract):
            mismatched.append(f"{name}: interface member is not callable")
            continue
        expected = _parameters(contract, drop_self=True)
        actual = _parameters(implementation, drop_self=True)
        if actual != expected:
            mismatched.append(f"{name}: expected {expected}, got {actual}")
    assert not mismatched, "Interface mismatch:\n" + "\n".join(mismatched)


def test_policy_methods_are_callable_and_keep_their_behaviour(tmp_path: Path) -> None:
    provider = DeeplatformGateway(Settings(data_dir=tmp_path / "state"))

    normalized = provider.normalize_config(deepcopy(LEGACY))
    assert normalized["datafactory"]["type"] == "BatteryLifeDatasetFactory"

    assert provider.task_descriptor("LPFT") == TaskDescriptor("finetune", True, False)
    assert provider.task_descriptor("BatteryLifeEvaluate") == TaskDescriptor("evaluate", True, True)
    assert provider.task_for(LEGACY) == TaskDescriptor("train", False, False)
    assert provider.task_for({"task": {"type": "BatteryLifeFinetune"}}).requires_checkpoint

    assert provider.managed_split_factories() == frozenset(
        {"batterylifedatasetfactory", "batterylifexqdateset"}
    )

    validation = provider.structure_config(deepcopy(FINETUNE))
    assert validation["mate"]["pretrain_path"] == BOUND_CHECKPOINT_PLACEHOLDER
    train = {"mate": {}, "task": {"type": "BatteryLifeRun"}}
    assert provider.structure_config(train) is train

    bound = provider.bind_managed_split(
        {
            "datafactory": {
                "type": "BatteryLifeDatasetFactory",
                "params": {"dataset": "d"},
            }
        },
        Path("/tmp/experiment/inputs/split.json"),
    )
    assert bound["datafactory"]["params"]["split_file"] == "/tmp/experiment/inputs/split.json"

    unmanaged = {"datafactory": {"type": "OtherFactory", "params": {}}}
    assert provider.bind_managed_split(unmanaged, Path("/tmp/split.json")) == unmanaged


def test_evaluate_decides_without_a_training_process(tmp_path: Path) -> None:
    provider = DeeplatformGateway(Settings(data_dir=tmp_path / "state"))
    normalized = provider.normalize_config(deepcopy(LEGACY))
    split = {"dataset": "d", "train": ["a.pkl"], "val": ["b.pkl"], "test": ["c.pkl"]}

    decision = provider.evaluate(normalized, split)

    assert decision.supported
    assert decision.limitations == ()

    empty = provider.evaluate(normalized, {"dataset": "d", "train": [], "val": [], "test": []})
    assert not empty.supported
    assert "empty_training_partition" in empty.limitations


@pytest.mark.parametrize(
    "method, arguments",
    [
        ("config_schema", ()),
        ("tasks", ()),
        ("components", ()),
        ("validate_structure", ({"mate": {}},)),
        ("inspect_checkpoint", (Path("/nonexistent"),)),
        ("check_checkpoint", ({"mate": {}}, Path("/nonexistent"))),
        ("write_pretrain", (Path("/nonexistent"), Path("/nonexistent"))),
        ("prepare", ({},)),
        ("spawn", ({},)),
        ("observe", ({},)),
        ("signal", ({}, "kill")),
    ],
)
def test_provider_surface_matches_interface_arity(method: str, arguments: tuple) -> None:
    implementation = inspect.getattr_static(DeeplatformGateway, method)
    parameters = _parameters(implementation, drop_self=True)
    assert len(arguments) <= len(parameters)
    head = [name for name, _, _ in parameters[: len(arguments)]]
    assert len(head) == len(arguments)

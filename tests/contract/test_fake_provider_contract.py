"""The reference fake implements the whole core training-provider contract."""

from __future__ import annotations

import inspect
import json
from pathlib import Path
from typing import get_protocol_members

from batteryland.app.config import Settings
from batteryland.providers.data_formats import LabelReader, ProviderDataFormats
from batteryland.providers.features import ModelFeatures
from batteryland.providers.interface import TrainingProvider
from batteryland.providers.records import TaskDescriptor
from tests.providers.fake_provider import FakeProvider, create_provider


def _parameters(callable_value, *, drop_self: bool) -> list[tuple[str, object, bool]]:
    parameters = list(inspect.signature(callable_value).parameters.values())
    if drop_self and parameters and parameters[0].name in {"self", "cls"}:
        parameters = parameters[1:]
    return [
        (parameter.name, parameter.kind, parameter.default is inspect.Parameter.empty)
        for parameter in parameters
    ]


def test_fake_is_a_training_provider_with_every_interface_member(tmp_path: Path) -> None:
    provider = create_provider(Settings(data_dir=tmp_path / "state"))

    assert isinstance(provider, FakeProvider)
    assert isinstance(provider, TrainingProvider)
    assert provider.revision() == provider.facts().revision
    assert provider.facts().name == "fake"
    assert provider.runtime.is_dir()
    assert provider.export_script().is_file()

    missing = [
        name for name in get_protocol_members(TrainingProvider) if not hasattr(FakeProvider, name)
    ]
    assert not missing, f"Fake provider misses interface members: {sorted(missing)}"


def test_fake_interface_arguments_match_the_contract() -> None:
    mismatched: list[str] = []
    for name in sorted(get_protocol_members(TrainingProvider)):
        contract = getattr(TrainingProvider, name)
        implementation = inspect.getattr_static(FakeProvider, name)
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


def test_fake_capabilities_are_structural_and_policy_is_complete(tmp_path: Path) -> None:
    provider = create_provider(Settings(data_dir=tmp_path / "state"))

    formats = provider.data_formats()
    assert isinstance(formats, ProviderDataFormats)
    assert isinstance(formats.provider_labels(), LabelReader)
    assert isinstance(provider.model_features(), ModelFeatures)
    assert formats.split_manifests() is None
    manifest = formats.read_split(
        json.dumps(
            {
                "dataset": "demo",
                "train": ["a.pkl"],
                "val": ["b.pkl"],
                "test": ["c.pkl"],
            }
        ).encode()
    )
    assert manifest.document()["dataset"] == "demo"
    assert formats.dataset_labels(tmp_path).label("demo", "a.pkl") is None

    assert provider.task_descriptor("FakeTrain") == TaskDescriptor("train", False, False)
    assert provider.task_descriptor("FakeFinetune") == TaskDescriptor("finetune", True, False)
    assert provider.task_for({"task": {"type": "FakeFinetune"}}).requires_checkpoint
    assert provider.managed_split_factories() == frozenset()

    factory = {"type": "FakeDatasetFactory", "params": {"dataset": "demo"}}
    split = {"dataset": "demo", "train": ["a.pkl"], "val": ["b.pkl"], "test": ["c.pkl"]}
    assert provider.evaluate({"datafactory": factory}, split).supported
    empty = provider.evaluate(
        {"datafactory": factory},
        {"dataset": "demo", "train": [], "val": ["b.pkl"], "test": ["c.pkl"]},
    )
    assert not empty.supported
    assert empty.limitations == ("empty_training_partition",)

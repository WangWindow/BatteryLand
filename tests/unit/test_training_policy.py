"""The shared data-factory policy treats the XQ factory like the BatteryLand adapter."""

from typing import Any

import pytest

from batteryland.common.errors import DomainError
from batteryland.experiments.training.provider.policy import (
    BUILTIN_BATTERY_FACTORY,
    EMPTY_TRAINING_PARTITION,
    MANAGED_SPLIT_FACTORIES,
    XQ_BATTERY_FACTORY,
    SplitFacts,
    evaluate,
)


def config(factory_type: str, split_file: Any = None) -> dict[str, Any]:
    params: dict[str, Any] = {"dataset": "custom"}
    if split_file is not None:
        params["split_file"] = split_file
    return {"datafactory": {"type": factory_type, "params": params}}


SPLIT = {"dataset": "custom", "train": ["a.pkl"], "val": ["b.pkl"], "test": ["c.pkl"]}


@pytest.mark.parametrize("factory_type", sorted(MANAGED_SPLIT_FACTORIES))
def test_policy_accepts_a_custom_split_for_every_managed_factory(factory_type: str):
    decision = evaluate(config(factory_type), SPLIT, SplitFacts(builtin=False))

    assert decision.supported is True
    assert decision.limitations == ()
    assert decision.platform_managed_split is True
    assert decision.factory_type == factory_type


@pytest.mark.parametrize("factory_type", sorted(MANAGED_SPLIT_FACTORIES))
def test_policy_reports_empty_partitions_for_every_managed_factory(factory_type: str):
    split = SPLIT | {"val": []}

    decision = evaluate(config(factory_type), split, SplitFacts(builtin=False))

    assert decision.supported is False
    assert decision.limitations == (EMPTY_TRAINING_PARTITION,)
    assert decision.empty_partitions is True


@pytest.mark.parametrize("factory_type", sorted(MANAGED_SPLIT_FACTORIES))
def test_policy_rejects_a_user_supplied_split_file_for_every_managed_factory(
    factory_type: str,
):
    with pytest.raises(DomainError, match="split_file is assigned by the platform"):
        evaluate(
            config(factory_type, "/tmp/split.json"),
            SPLIT,
            SplitFacts(builtin=False),
        )


def test_policy_allows_the_platform_assigned_split_file_during_preparation(tmp_path):
    decision = evaluate(
        config(XQ_BATTERY_FACTORY, str(tmp_path / "split.json")),
        SPLIT,
        SplitFacts(builtin=False, managed_split_path=tmp_path / "split.json"),
    )

    assert decision.supported is True
    assert decision.platform_managed_split is True


def test_policy_still_requires_the_adapter_for_the_builtin_factory():
    decision = evaluate(
        config(BUILTIN_BATTERY_FACTORY),
        SPLIT,
        SplitFacts(builtin=False),
    )

    assert decision.supported is False
    assert decision.limitations == ("custom_split_requires_batterylife_adapter",)

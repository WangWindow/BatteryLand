from pathlib import Path

import pytest

from batteryland.app.config import Settings
from batteryland.common.errors import DomainError
from batteryland.experiments.document.bindings import SplitReference, parse_split_text
from batteryland.experiments.document.yaml import parse_document
from batteryland.providers.deeplatform.gateway import DeeplatformGateway
from tests.support import train_config

LEGACY_CONFIG = train_config(factory="BatteryLandBatteryLifeDatasetFactory")


def test_retired_battery_factory_name_is_rewritten_before_the_provider(tmp_path: Path):
    provider = DeeplatformGateway(Settings(data_dir=tmp_path / "state"))
    config, envelope = parse_document(LEGACY_CONFIG)
    assert envelope is None
    config = provider.normalize_config(config)

    assert config["datafactory"]["type"] == "BatteryLifeDatasetFactory"


@pytest.mark.parametrize(
    "split",
    [
        '{"dataset":"demo","train":["a.pkl"],"val":[],"test":[],"other":[]}',
        '{"dataset":"demo","train":["../a.pkl"],"val":[],"test":[]}',
        '{"dataset":"demo","train":["a.pkl"],"val":["a.pkl"],"test":[]}',
        '{"dataset":"demo","train":["a.pkl","a.pkl"],"val":[],"test":[]}',
        '{"dataset":"demo","train":["a.pkl"],"train":[],"val":[],"test":[]}',
    ],
)
def test_split_input_rejects_unsafe_or_ambiguous_members(split: str):
    with pytest.raises(DomainError) as error:
        parse_split_text(split)

    assert error.value.symbol == "invalid_input"


@pytest.mark.parametrize(
    ("split_id", "split_version"),
    [
        (None, None),
        ("split", None),
        (None, 1),
        ("", 1),
        ("split", 0),
        ("split", True),
    ],
)
def test_split_reference_requires_one_complete_binding(
    split_id: str | None, split_version: int | None
):
    with pytest.raises(DomainError) as error:
        SplitReference(split_id, split_version)

    assert error.value.symbol == "invalid_input"
    assert error.value.message == "Bind a split id and version together"


def test_split_reference_owns_the_signed_receipt_reference():
    reference = SplitReference("split", 2)

    assert reference.receipt_ref == {"id": "split", "version": 2}

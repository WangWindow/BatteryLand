import pytest

from batteryland.common.errors import DomainError
from batteryland.experiments.validated import parse_inputs

CONFIG = "mate:\n  device: auto\n"
LEGACY_CONFIG = """mate:
  device: auto
datafactory:
  type: BatteryLandBatteryLifeDatasetFactory
  params:
    dataset: demo
"""
SPLIT = '{"dataset":"demo","train":["a.pkl"],"val":["b.pkl"],"test":["c.pkl"]}'


def test_retired_battery_factory_name_is_rewritten_before_the_provider():
    config, _ = parse_inputs(LEGACY_CONFIG, SPLIT)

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
        parse_inputs(CONFIG, split)

    assert error.value.symbol == "invalid_input"

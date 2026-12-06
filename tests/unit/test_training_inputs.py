from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.experiments.validated import parse_inputs
from batteryland.providers.deeplatform.gateway import DeeplatformGateway

CONFIG = "mate:\n  device: auto\n"
LEGACY_CONFIG = """mate:
  device: auto
datafactory:
  type: BatteryLandBatteryLifeDatasetFactory
  params:
    dataset: demo
"""
SPLIT = '{"dataset":"demo","train":["a.pkl"],"val":["b.pkl"],"test":["c.pkl"]}'


def test_retired_battery_factory_name_is_rewritten_before_the_provider(tmp_path: Path):
    provider = DeeplatformGateway(Settings(data_dir=tmp_path / "state"))
    config, _ = parse_inputs(LEGACY_CONFIG, SPLIT)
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
        parse_inputs(CONFIG, split)

    assert error.value.symbol == "invalid_input"

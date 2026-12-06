import pytest

from batteryland.experiments.artifacts.service import ArtifactService


class ProviderStub:
    @staticmethod
    def managed_split_factories() -> frozenset[str]:
        return frozenset({"batterylifedatasetfactory", "batterylifexqdateset"})


def editor() -> ArtifactService:
    return ArtifactService(
        units=object(),  # type: ignore[arg-type]
        provider=ProviderStub(),  # type: ignore[arg-type]
        files=object(),  # type: ignore[arg-type]
        checkpoint_limit=1,
    )


@pytest.mark.parametrize(
    "factory_type",
    ["BatteryLifeDatasetFactory", "BatteryLifeXQDateset"],
)
def test_managed_factory_schema_hides_platform_managed_split_file(factory_type: str):
    source_schema = {
        "params": [
            {"name": "dataset", "configurable": True},
            {
                "name": "split_file",
                "configurable": True,
                "has_default": True,
                "default": None,
            },
        ],
        "required": ["dataset"],
        "defaults": {"split_file": None},
        "injected_params": [],
    }

    component = editor()._component_for_editor(
        {
            "scope": "datafactory",
            "type": factory_type,
            "schema": source_schema,
        }
    )

    schema = component["schema"]
    assert [item["name"] for item in schema["params"]] == ["dataset"]
    assert schema["defaults"] == {}
    assert schema["injected_params"] == [{"name": "split_file", "source": "BatteryLand execution"}]
    assert source_schema["params"][1]["configurable"] is True


def test_unrelated_component_schema_is_returned_unchanged():
    schema = {"params": [{"name": "split_file", "configurable": True}]}
    component = {
        "scope": "datafactory",
        "type": "anotherfactory",
        "schema": schema,
    }

    assert editor()._component_for_editor(component) == component

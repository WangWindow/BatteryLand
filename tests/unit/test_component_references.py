"""Native configurations expose the component types they reference."""

from batteryland.experiments.components.references import component_references


def test_references_follow_registry_scopes_and_lists() -> None:
    config = {
        "mate": {"seed": 1, "device": "auto"},
        "task": {"type": "BatteryLifeRun"},
        "model": {"type": "CPMLP", "params": {"d_model": 128}},
        "metric": [{"type": "mape"}, {"type": "MAE"}, {"type": "mape"}],
        "datafactory": {"type": "BatteryLandBatteryLifeDatasetFactory", "params": {}},
        "runtime": {"type": "accelerator", "params": {"device": "@device"}},
    }
    assert component_references(config) == [
        ("datafactory", "batterylandbatterylifedatasetfactory"),
        ("metric", "mae"),
        ("metric", "mape"),
        ("model", "cpmlp"),
        ("runtime", "accelerator"),
        ("task", "batteryliferun"),
    ]


def test_nested_parameter_types_are_not_component_references() -> None:
    assert component_references(
        {"model": {"type": "CPMLP", "params": {"inner": {"type": "not-a-component"}}}}
    ) == [("model", "cpmlp")]
    assert component_references({}) == []
    assert component_references({"mate": {"type": "ignored"}}) == []

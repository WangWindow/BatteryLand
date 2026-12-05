import json

from batteryland.experiments.results.metrics import normalize_metrics
from batteryland.experiments.results.service import _best_metric_record


def test_provider_units_use_component_identity_and_preserve_custom_null():
    values = normalize_metrics(
        {"epoch": 1, "test": {"mape": 0.1, "seen_acc15": 85, "ABC": None}},
        {
            "metric": [{"type": "mape"}, {"type": "accuracy", "name": "acc15"}],
            "task": {"type": "BatteryLifeRun"},
        },
    )
    assert [(item["value"], item["unit"], item["granularity"]) for item in values] == [
        (0.1, "ratio", "window"),
        (85, "percent", "window"),
        (None, "unknown", "window"),
    ]


def test_best_metric_record_follows_the_earlystop_direction_and_delta():
    config = {
        "others": [
            {
                "type": "earlystop",
                "params": {
                    "monitor": "acc15",
                    "which_is_better": "higher",
                    "delta": 0.1,
                },
            }
        ]
    }
    content = (
        "\n".join(
            json.dumps({"epoch": epoch, "validation": {"acc15": value}})
            for epoch, value in ((1, 70.0), (2, 75.0), (3, 75.05), (4, 74.0))
        )
        + "\n"
    ).encode()

    best = _best_metric_record(content, config)

    assert best is not None and best["epoch"] == 2

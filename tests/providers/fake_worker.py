"""Write the result files the BatteryLand core expects from a training run.

This worker is launched by ``fake_provider.FakeProvider.spawn`` with the API's
own interpreter.  It deliberately uses only the standard library, keeps the
process short-lived, and never imports a training framework.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path


def _safetensors() -> bytes:
    header = json.dumps({"__metadata__": {"format": "fake"}}).encode("utf-8")
    return len(header).to_bytes(8, "little") + header


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--directory", type=Path, required=True)
    args = parser.parse_args()
    directory = args.directory
    directory.mkdir(parents=True, exist_ok=True)

    metrics = [
        {"epoch": 1, "validation": {"mape": 0.2}, "test": {"mape": 0.2}},
        {"epoch": 2, "validation": {"mape": 0.1}, "test": {"mape": 0.1}},
    ]
    (directory / "metrics.jsonl").write_text(
        "\n".join(json.dumps(item) for item in metrics) + "\n",
        encoding="utf-8",
    )
    best_result = {
        "epoch": 2,
        "test": {"mape": 0.1},
        "test_predictions": [{"file_name": "c.pkl", "prediction": 9, "target": 10}],
    }
    (directory / "best_result.json").write_text(json.dumps(best_result), encoding="utf-8")
    (directory / "status.json").write_text(json.dumps({"status": "completed"}), encoding="utf-8")

    checkpoint = directory / "checkpoint"
    checkpoint.mkdir(parents=True, exist_ok=True)
    (checkpoint / "model.safetensors").write_bytes(_safetensors())
    (checkpoint / "label_scaler").write_bytes(b"fake-label-scaler\n")
    (checkpoint / "life_class_scaler").write_bytes(b"fake-life-class-scaler\n")
    print("fake provider training finished")


if __name__ == "__main__":
    main()

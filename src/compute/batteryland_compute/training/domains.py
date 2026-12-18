"""Compare two training cohorts through a frozen source encoder."""

import json
from pathlib import Path

import numpy as np
import torch

from batteryland_compute.models.cycle import build_model
from batteryland_compute.training.eol import load_weights


def early_features(values: np.ndarray) -> dict[str, np.ndarray]:
    """Summarize the window. The final axis is charge then discharge."""
    half = values.shape[-1] // 2
    current = values[:, :, 1, :]
    voltage = values[:, :, 0, half:]
    capacity = values[:, :, 2, half:].max(axis=-1)
    summaries = {
        "charge_rate": current[:, :, :half].mean(axis=(1, 2)),
        "discharge_rate": -current[:, :, half:].mean(axis=(1, 2)),
        "voltage": voltage.mean(axis=(1, 2)),
        "capacity": capacity[:, -1],
    }
    if values.shape[1] > 1:
        summaries["capacity_change"] = capacity[:, -1] - capacity[:, 0]
        summaries["voltage_change"] = voltage[:, -1].mean(-1) - voltage[
            :, 0
        ].mean(-1)
    return summaries


def projection(hidden: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Center both domains together. Return zeros on axes without variation."""
    matrix = hidden.astype(np.float64)
    matrix -= matrix.mean(axis=0)
    left, singular, right = np.linalg.svd(matrix, full_matrices=False)
    coords = left[:, :2] * singular[:2]
    for i in range(2):
        if right[i, np.abs(right[i]).argmax()] < 0:
            coords[:, i] *= -1
    variance = singular**2
    total = variance.sum()
    explained = variance[:2] / total if total else np.zeros(2)
    return coords, explained


@torch.inference_mode()
def analyze() -> None:
    spec = json.loads(Path("diagnose.json").read_text(encoding="utf-8"))
    config = spec["config"]
    torch.set_num_threads(2)
    torch.use_deterministic_algorithms(True)
    model = build_model(config)
    load_weights("source.npz", model)
    model.eval().to("cuda:0")
    array = np.fromfile("inputs.f32", dtype="<f4").reshape(
        spec["count"], config["early_cycles"], 3, config["points_per_cycle"]
    )
    encoded = []
    for batch in torch.from_numpy(array).split(16):
        hidden = model.sequence(model.cycles(batch.to("cuda:0")))
        # Exclude padding from the mean of visible positions.
        hidden = hidden.reshape(len(batch), -1, config["width"])
        encoded.append(
            hidden[:, : config["early_cycles"]].mean(dim=1).cpu().numpy()
        )
    features = np.concatenate(encoded, axis=0)
    coordinates, explained = projection(features)
    result = {
        "early": {k: v.tolist() for k, v in early_features(array).items()},
        "hidden": features.T.tolist(),
        "coordinates": coordinates.tolist(),
        "explained": explained.tolist(),
    }
    Path("projection.json").write_text(
        json.dumps(result, allow_nan=False), encoding="utf-8"
    )

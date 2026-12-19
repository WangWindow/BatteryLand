"""Compare two training cohorts through a frozen source encoder of deeplatform.

The encoder is a model class of deeplatform with the weights of a source run.
"""

import json
from pathlib import Path

import numpy as np
import torch

from batteryland_compute.analysis.model_features import embedding, network, pad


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


def analyze() -> None:
    spec = json.loads(Path("diagnose.json").read_text(encoding="utf-8"))
    torch.set_num_threads(2)
    torch.use_deterministic_algorithms(True)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = network(spec["model"], spec["checkpoint"], 0).to(device)
    array = np.fromfile("inputs.f32", dtype="<f4").reshape(
        spec["count"], *spec["shape"]
    )
    # 源模型的窗口可能比目标域的观察窗口长。
    # 与平台一样补零，并用掩码标出观测到的循环。
    capacity = spec["model"]["params"]["early_cycle_threshold"]
    observed = spec["shape"][0]
    encoded = []
    for batch in torch.from_numpy(array).split(16):
        values = pad(batch, observed, capacity).to(device)
        mask = torch.zeros(values.shape[:2], device=device)
        mask[:, :observed] = 1
        encoded.append(
            embedding(model, values, mask, spec["width"]).cpu().numpy()
        )
    features = np.concatenate(encoded, axis=0)
    if not np.isfinite(features).all():
        raise ValueError("Non-finite embeddings")
    coordinates, explained = projection(features)
    result = {
        "device": device,
        "early": {k: v.tolist() for k, v in early_features(array).items()},
        "hidden": features.T.tolist(),
        "coordinates": coordinates.tolist(),
        "explained": explained.tolist(),
    }
    Path("projection.json").write_text(
        json.dumps(result, allow_nan=False), encoding="utf-8"
    )

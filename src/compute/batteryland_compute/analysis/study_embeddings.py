"""Extract pre-head EOL features on the assigned GPU."""

import json
from pathlib import Path

import numpy as np
import polars as pl
import torch

from batteryland_compute.models.cycle import build_model
from batteryland_compute.training.eol import Scale, load_weights


@torch.inference_mode()
def encode() -> None:
    request = json.loads(Path("study.json").read_text(encoding="utf-8"))
    config = request["architecture"]
    spec = request["spec"]
    cycles = config["early_cycles"]
    torch.manual_seed(spec["seed"])
    torch.use_deterministic_algorithms(True)
    model = build_model(config)
    if "weights" in spec:
        load_weights("weights.npz", model, target=Scale(0.0, 1.0))
    model.eval().to("cuda:0")
    for item in request["files"]:
        if item["cached"]:
            continue
        index = item["index"]
        path = Path(f"{index}.npz")
        with np.load(path, allow_pickle=False) as archive:
            inputs, ends, numbers = (
                archive["inputs"],
                archive["ends"],
                archive["numbers"],
            )
            nominal = float(archive["nominal"])
        rows = []
        for offset in range(0, len(ends), 32):
            part = np.stack(
                [
                    inputs[i + 1 - cycles : i + 1]
                    for i in ends[offset : offset + 32]
                ]
            )
            hidden = model.sequence(
                model.cycles(torch.from_numpy(part).to("cuda:0"))
            )
            if hidden.ndim == 3:
                hidden = hidden.mean(dim=1)
            rows.append(hidden.flatten(1).cpu().numpy())
        matrix = np.concatenate(rows)
        if not np.isfinite(matrix).all():
            raise ValueError("Non-finite embeddings")
        frame = pl.DataFrame(
            {
                "cycle": numbers,
                "position": ends + 1,
                "nominal_capacity_Ah": np.full(len(ends), nominal),
                "embedding": matrix,
            }
        )
        frame.fill_nan(None).write_parquet(
            f"{index}.parquet", compression="zstd", compression_level=2
        )
        path.unlink()

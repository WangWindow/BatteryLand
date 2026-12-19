"""Extract pre-head EOL features with the model classes of deeplatform."""

import json
from pathlib import Path

import numpy as np
import polars as pl
import torch

from batteryland_compute.analysis.model_features import embedding, network, pad


def encode() -> None:
    request = json.loads(Path("study.json").read_text(encoding="utf-8"))
    spec = request["spec"]
    source = request["embedding"]
    width = source["model"]["params"]["d_model"]
    cycles = request["architecture"]["early_cycles"]
    capacity = source["model"]["params"]["early_cycle_threshold"]
    torch.set_num_threads(2)
    torch.use_deterministic_algorithms(True)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = network(source["model"], source["checkpoint"], spec["seed"]).to(
        device
    )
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
            # 窗口比模型训练时的长度短时，与平台一样补零，
            # 并用掩码标出观测到的循环。
            values = pad(torch.from_numpy(part), cycles, capacity).to(device)
            mask = torch.zeros(values.shape[:2], device=device)
            mask[:, :cycles] = 1
            hidden = embedding(model, values, mask, width)
            rows.append(hidden.cpu().numpy())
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

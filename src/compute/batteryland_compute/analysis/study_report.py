"""Assemble immutable, bounded results from per-cell Parquet snapshots."""

import json
from collections import defaultdict
from pathlib import Path

import numpy as np
import polars as pl

from batteryland_compute.analysis.study_stats import analyze_physical
from batteryland_compute.analysis.study_vectors import (
    compare_cells,
    pool_vectors,
    project,
)


def _sample(candidates, maximum, rng):
    if len(candidates) <= maximum:
        return candidates
    return [
        candidates[i]
        for i in sorted(rng.choice(len(candidates), maximum, replace=False))
    ]


def _point(cell, position, cycle, xy):
    return {
        "group": cell["key"],
        "cell": cell["name"],
        "file": cell["id"],
        "sourceId": cell["sourceId"],
        "digest": cell["digest"],
        "cycle": float(cycle)
        if cycle is not None and np.isfinite(cycle)
        else None,
        "position": int(position) if position is not None else None,
        "x": float(xy[0]),
        "y": float(xy[1]),
    }


def _median(array):
    if not array:
        return None
    return float(np.median(array))


def _physical(tables, spec, groups, files, limit, rng, result):
    frame = pl.concat(tables, how="vertical_relaxed", rechunk=True)
    result["samples"] = frame.height
    coords = analyze_physical(frame, spec, groups, result)
    if coords is None:
        return
    keys = frame["key"].to_numpy()
    for group in groups:
        indices = _sample(np.flatnonzero(keys == group["key"]), limit, rng)
        for index in indices:
            row = frame.row(int(index), named=True)
            result["points"].append(
                _point(
                    files[row["index"]],
                    row["position"],
                    row["cycle"],
                    coords[index],
                )
            )


def compare():
    request = json.loads(Path("study.json").read_text(encoding="utf-8"))
    spec = request["spec"]
    model = spec["space"] == "model"
    level = spec["level"]
    files = {item["index"]: item for item in request["files"]}
    counts = defaultdict(list)
    for cell in files.values():
        counts[cell["key"]].append(cell)
    groups = []
    limit = min(spec["points"], max(1, 6000 // len(counts)))
    rng = np.random.default_rng(spec["seed"])
    result = dict(
        groups=groups,
        method="pca",
        dimensions=0,
        explained=[],
        samples=0,
        points=[],
        features=[],
        dropped=[],
        pairs=[],
        warnings=[],
    )
    tables = []
    cells = []
    points = []
    total_bytes = 0
    for item in request["groups"]:
        key = item["key"]
        members = counts[key]
        if not members:
            result["warnings"].append(item["name"] + " 没有可分析的数据。")
            continue
        group = dict(
            key=key,
            name=item["name"],
            source=members[0]["source"],
            cells=len(members),
            cycles=0,
            samples=0,
        )
        capacities = []
        measured = 0
        # Bound displayed vectors with a reservoir per group.
        candidates = []
        for cell in members:
            index = cell["index"]
            table = pl.read_parquet(f"{index}.parquet")
            group["cycles"] += table.height
            nominal = table["nominal_capacity_Ah"][0]
            if nominal and np.isfinite(nominal):
                capacities.append(nominal)
            if model:
                vectors = table["embedding"].to_numpy().astype(np.float64)
                result["dimensions"] = vectors.shape[1]
                pooled = pool_vectors(vectors, spec["pool"])
                mean = pooled.mean(axis=0)
                cells.append((cell, mean))
                series = (
                    [(None, None, mean)]
                    if level == "cell"
                    else zip(
                        table["position"], table["cycle"], pooled, strict=True
                    )
                )
                for position, cycle, vector in series:
                    group["samples"] += 1
                    if len(candidates) < limit:
                        candidates.append(
                            (cell, position, cycle, vector.copy())
                        )
                    else:
                        slot = rng.integers(group["samples"])
                        if slot < limit:
                            candidates[slot] = (
                                cell,
                                position,
                                cycle,
                                vector.copy(),
                            )
            else:
                measured += int(table["temperature_available"].sum())
                if level == "cell":
                    table = table.select(pl.all().median()).with_columns(
                        pl.lit(None).alias("position"),
                        pl.lit(None).alias("cycle"),
                    )
                group["samples"] += table.height
                table = table.with_columns(
                    pl.lit(index).alias("index"),
                    pl.lit(key).alias("key"),
                    pl.lit(cell["source"]).alias("source"),
                )
                total_bytes += table.estimated_size()
                if total_bytes > 768 * 1024**2:
                    raise MemoryError("Too many samples")
                tables.append(table)
        group["nominal"] = _median(capacities)
        group["temperature"] = None if model else measured / group["cycles"]
        result["samples"] += group["samples"]
        groups.append(group)
        points.extend(candidates)
    if model:
        if result["samples"] > len(points):
            result["warnings"].append(
                f"二维图按数据集抽样 {len(points)} 条，余弦距离仍使用全部电池。"
            )
        result["model"] = compare_cells(cells, groups, result["warnings"])
        result["model"]["dimensions"] = result["dimensions"]
        if (
            spec["pool"]
            and spec["pool"] < result["dimensions"]
            and result["dimensions"] % spec["pool"]
        ):
            result["warnings"].append(
                "池化维度不能整除原始维度，保留原始表示。"
            )
        coords = project([point[3] for point in points], spec, result)
        if coords is not None:
            result["points"] = [
                _point(*point[:3], xy)
                for point, xy in zip(points, coords, strict=True)
            ]
    else:
        _physical(tables, spec, groups, files, limit, rng, result)
    Path("report.json").write_text(
        json.dumps(
            result, allow_nan=False, ensure_ascii=False, separators=(",", ":")
        ),
        encoding="utf-8",
    )

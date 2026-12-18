"""Compute physical shift in original units, omitting missing values."""

from itertools import product

import numpy as np
import polars as pl

from batteryland_compute.analysis.physical import feature_group, is_comparable


def _valid(array):
    return array[np.isfinite(array)]


def _describe(x):
    if not len(x):
        return None
    lower, first, median, third, upper = np.quantile(x, [0, 0.25, 0.5, 0.75, 1])
    return dict(
        n=len(x),
        mean=float(x.mean()),
        std=float(x.std()),
        median=float(median),
        min=float(lower),
        q1=float(first),
        q3=float(third),
        max=float(upper),
    )


def _distance(a, b):
    """Integrate the empirical CDF gap to get the Wasserstein distance."""
    if min(len(a), len(b)) < 2:
        return None, None
    combined = np.sort(np.concatenate([a, b]))
    std = combined.std()
    if std <= 1e-12:
        return None, None
    x = combined[:-1]
    lhs = np.searchsorted(a, x, side="right") / len(a)
    rhs = np.searchsorted(b, x, side="right") / len(b)
    return float(np.dot(np.abs(lhs - rhs), np.diff(combined)) / std), float(
        (b.mean() - a.mean()) / std
    )


def _profile(name, x, source, slices, groups):
    a = np.sort(_valid(x[source]))
    b = np.sort(_valid(x[~source]))
    wd, smd = _distance(a, b)
    values = _valid(x)
    edges = np.linspace(values.min(), values.max(), 49)
    parts = []
    series = {}
    for key, subset in [
        ("source", a),
        ("target", b),
        *((key, np.sort(_valid(x[mask]))) for key, mask in slices.items()),
    ]:
        series[key] = subset
        parts.append(
            dict(
                key=key,
                stats=_describe(subset),
                counts=np.histogram(subset, bins=edges)[0].tolist(),
            )
        )
    return dict(
        name=name,
        group=feature_group(name),
        source=_describe(a),
        target=_describe(b),
        delta=float(b.mean() - a.mean()) if len(a) and len(b) else None,
        smd=smd,
        importance=wd,
        edges=edges.tolist(),
        distributions=parts,
    ), series


def _projections(values, fit_mask):
    fit = values[fit_mask]
    medians = np.array(
        [
            np.median(clean) if (clean := _valid(col)).size else 0.0
            for col in fit.T
        ]
    )
    clean = np.where(np.isfinite(values), values, medians)
    scale = clean[fit_mask].std(axis=0)
    normalized = (clean - clean[fit_mask].mean(axis=0)) / np.where(
        scale > 1e-12, scale, 1.0
    )
    fit = normalized[fit_mask]
    eig, vec = np.linalg.eigh(fit.T @ fit)
    eig = eig[::-1].clip(min=0)
    axes = vec[:, ::-1][:, :2].copy()
    # Fix PCA sign so an identical request has identical plot orientation.
    axes *= np.where(
        axes[np.abs(axes).argmax(axis=0), np.arange(axes.shape[1])] < 0, -1, 1
    )
    xy = normalized @ axes
    explained = eig[:2] / max(eig.sum(), 1e-12)
    if xy.shape[1] == 1:
        xy = np.pad(xy, ((0, 0), (0, 1)))
        axes = np.pad(axes, ((0, 0), (0, 1)))
        explained = np.pad(explained, (0, 1))
    return xy, explained.tolist(), axes


def analyze_physical(
    frame: pl.DataFrame, spec: dict, groups: list[dict], result: dict
):
    source = frame["source"].to_numpy()
    labels = frame["key"].to_numpy()
    slices = {g["key"]: np.flatnonzero(labels == g["key"]) for g in groups}
    sources = [g["key"] for g in groups if g["source"]]
    targets = [g["key"] for g in groups if not g["source"]]
    columns = []
    pairs = {(a, b): [] for a, b in product(sources, targets)}
    for name in frame.columns:
        if name in (
            "source",
            "key",
            "index",
            "position",
            "cycle",
        ) or not is_comparable(name):
            continue
        values = frame[name].to_numpy().astype(np.float64)
        coverage = min(
            (np.isfinite(values[slices[g["key"]]]).mean(), g["name"])
            for g in groups
        )
        finite = _valid(values)
        reason = None
        if spec.get("groups") and feature_group(name) not in spec["groups"]:
            reason = "未选择该特征组"
        elif name in spec.get("exclude", []):
            reason = "已手动排除"
        elif coverage[0] < spec["coverage"]:
            reason = f"{coverage[1]} 有效样本仅 {coverage[0]:.1%}"
        elif not len(finite) or finite.min() == finite.max():
            reason = "无有效数值或取值恒定"
        if reason:
            result["dropped"].append(dict(name=name, reason=reason))
            continue
        profile, series = _profile(name, values, source, slices, groups)
        result["features"].append(profile)
        columns.append(values)
        for (left, right), distances in pairs.items():
            distance, _ = _distance(series[left], series[right])
            if distance is not None:
                distances.append((distance, name))
    if not columns:
        result["warnings"].append(
            "没有满足条件的可比特征，请检查采样范围与最低覆盖率。"
        )
        return None
    matrix = np.stack(columns, axis=1)
    result["dimensions"] = len(columns)
    for (left, right), distances in pairs.items():
        result["pairs"].append(
            dict(
                source=left,
                target=right,
                distance=float(np.mean([d for d, _ in distances]))
                if distances
                else None,
                features=len(distances),
                top=[k for _, k in sorted(distances, reverse=True)[:3]],
            )
        )
    mask = (
        source
        if spec.get("fit") == "source"
        else np.ones(len(source), dtype=bool)
    )
    if mask.sum() < 2:
        result["warnings"].append(
            "PCA 拟合样本不足两条，请使用全部样本拟合或增加电池。"
        )
        for item in result["features"]:
            item["loading"] = [0, 0]
        return None
    coords, explained, loadings = _projections(matrix, mask)
    result["explained"] = explained
    for item, loading in zip(result["features"], loadings, strict=True):
        item["loading"] = loading.tolist()
    result["features"].sort(
        key=lambda f: -(f["importance"] if f["importance"] is not None else -1)
    )
    if any(
        g["temperature"] is not None and g["temperature"] < 0.5 for g in groups
    ):
        result["warnings"].append(
            "部分分组温度覆盖不足一半，差异可能由采集方式引起。"
        )
    return coords

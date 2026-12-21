"""Project for display and compute similarity on pooled original vectors."""

import numpy as np


def pool_vectors(values, pool):
    width = values.shape[1]
    if 1 < pool < width and width % pool == 0:
        return values.reshape(len(values), -1, pool).mean(axis=1)
    return values


def _nearest(a, b, exclude_self=False):
    matched = []
    distances = []
    for start in range(0, len(a), 128):
        sims = a[start : start + 128] @ b.T
        if exclude_self:
            indices = np.arange(len(sims))
            sims[indices, start + indices] = -np.inf
        matched.extend(sims.argmax(axis=1))
        distances.extend(np.clip(1 - sims.max(axis=1), 0, 2))
    return np.asarray(matched, dtype=int), np.asarray(distances)


def compare_cells(items, groups, warnings):
    rows = [(cell, vec) for cell, vec in items if np.linalg.norm(vec) > 1e-12]
    if len(rows) < len(items):
        warnings.append(
            f"{len(items) - len(rows)} 块电池的表示为零向量，无法计算余弦距离。"
        )
    source = [(cell, vec) for cell, vec in rows if cell["source"]]
    summary = []
    pairs = []
    if not source:
        warnings.append("源域没有可用于余弦距离的非零向量。")
        return dict(similarities=[], matches=[], threshold=None)
    values = np.stack([vec for _, vec in source])
    unit = values / np.linalg.norm(values, axis=1, keepdims=True)
    mean = values.mean(axis=0)
    threshold = None
    if len(source) > 1:
        _, distances = _nearest(unit, unit, True)
        threshold = float(np.quantile(distances, 0.95))
    else:
        warnings.append(
            "源域有效电池不足两块，无法估计源域内部距离的 95% 分位数。"
        )
    for group in groups:
        if group["source"]:
            continue
        target = [
            (cell, vec) for cell, vec in rows if cell["key"] == group["key"]
        ]
        nearest = distance = outside = None
        if target:
            y = np.stack([vec for _, vec in target])
            target_mean = y.mean(axis=0)
            norm = np.linalg.norm(mean) * np.linalg.norm(target_mean)
            if norm > 1e-12:
                distance = float(np.clip(1 - mean @ target_mean / norm, 0, 2))
            matched, delta = _nearest(
                y / np.linalg.norm(y, axis=1, keepdims=True), unit
            )
            nearest = float(delta.mean())
            if threshold is not None:
                outside = float((delta > threshold).mean())
            for (cell, _), index, d in zip(target, matched, delta, strict=True):
                other = source[index][0]
                pairs.append(
                    dict(
                        target=cell["key"],
                        source=other["key"],
                        targetCell=cell["name"],
                        sourceCell=other["name"],
                        distance=float(d),
                        outside=bool(d > threshold)
                        if threshold is not None
                        else None,
                    )
                )
        summary.append(
            dict(
                target=group["key"],
                distance=distance,
                nearest=nearest,
                outside=outside,
                count=len(target),
            )
        )
    return dict(similarities=summary, matches=pairs, threshold=threshold)


def project(vectors, spec, result):
    from sklearn.decomposition import PCA
    from sklearn.manifold import TSNE

    matrix = np.stack(vectors).astype(np.float64)
    count, width = matrix.shape
    dim = min(width, count, spec["pca"])
    result["model"].update(pool=width, pca=dim, perplexity=None)
    if count < 2 or not np.any(np.ptp(matrix, axis=0) > 1e-12):
        result["warnings"].append(
            "模型特征没有有效变化，无法投影。请核对权重和输入窗口。"
        )
        return None
    pca = PCA(n_components=dim, random_state=spec["seed"])
    values = pca.fit_transform(matrix)
    result["explained"] = pca.explained_variance_ratio_[:2].tolist()
    if spec["method"] == "tsne" and count >= 3 and dim >= 2:
        p = min(spec["perplexity"], max(1, (count - 1) / 3))
        result["method"] = "tsne"
        result["model"]["perplexity"] = p
        if p != spec["perplexity"]:
            result["warnings"].append(
                f"根据实际样本数，将困惑度调整为 {p:.2f}。"
            )
        return TSNE(
            n_components=2,
            perplexity=p,
            max_iter=1000,
            init="pca",
            learning_rate="auto",
            random_state=spec["seed"],
            n_jobs=1,
        ).fit_transform(values)
    if spec["method"] == "tsne":
        result["warnings"].append("投影样本不足 3 个或维度不足，已使用 PCA。")
    return values[:, :2] if dim >= 2 else np.pad(values, ((0, 0), (0, 1)))

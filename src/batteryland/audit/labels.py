"""Chinese labels for operation-log categories.

The stored value stays stable English-ish; the page renders the label so filters
need not hard-code a translation table.
"""

CATEGORY_LABELS: dict[str, str] = {
    "experiment": "实验",
    "dataset": "数据集",
    "federated_split": "联邦划分",
    "checkpoint": "权重",
    "component": "组件",
    "scheduler": "调度任务",
    "analysis": "分析",
    # ``bundle`` is no longer emitted; historical rows keep their stored value.
}

__all__ = ["CATEGORY_LABELS"]

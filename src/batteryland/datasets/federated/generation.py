"""Pure, deterministic client partitions for federated splits.

The input is the base split's train members.  Every method returns a list of
``{"name": ..., "files": [...]}`` clients and assigns every member to exactly
one client; the caller attaches the shared val/test file names.
"""

from __future__ import annotations

import math
import random
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any

from batteryland.common.errors import DomainError

FEDERATED_METHODS = ("random", "by_dataset", "by_dataset_ratio", "dirichlet")
DIRICHLET_ATTEMPTS = 32
DIRICHLET_MIN_CLIENT_SIZE = 2
MAX_SEED = 2**32


@dataclass(frozen=True, slots=True)
class FederatedMember:
    """One train member addressed by its file name and owning dataset/source."""

    file_name: str
    source: str


def generate_clients(
    members: Iterable[FederatedMember],
    *,
    method: str,
    client_count: int | None,
    ratio: float | None,
    alpha: float | None,
    seed: int,
    min_client_size: int | None = None,
) -> list[dict[str, Any]]:
    """Partition ``members`` into named clients with the requested method.

    Results depend only on the sorted member set, the method parameters and the
    seed.  Client names are ``client-1``..``client-N`` for random/Dirichlet
    partitions and the member's source name for the by-dataset methods.
    """
    if method not in FEDERATED_METHODS:
        raise DomainError("invalid_input", "未知的生成方式")
    if type(seed) is not int or not 0 <= seed < MAX_SEED:
        raise DomainError("invalid_input", "随机种子需在 0 到 2**32-1 之间")
    ordered = sorted(members, key=lambda member: (member.source, member.file_name))
    if not ordered:
        raise DomainError("invalid_input", "基础划分没有训练成员")
    names = [member.file_name for member in ordered]
    if len(names) != len(set(names)):
        raise DomainError("invalid_input", "训练成员的文件名必须唯一")

    rng = random.Random(seed)
    if method == "random":
        _reject_extra_parameters(method, ratio, alpha)
        return _random_clients(names, _required_client_count(client_count), rng)
    if method == "by_dataset":
        _reject_extra_parameters(method, ratio, alpha)
        return _by_dataset_clients(ordered, client_count)
    if method == "by_dataset_ratio":
        if alpha is not None:
            raise DomainError("invalid_input", "按数据集加比例只使用保留比例，不使用 Alpha")
        if ratio is None or not math.isfinite(ratio) or not 0 <= ratio <= 1:
            raise DomainError("invalid_input", "保留比例需在 0 到 1 之间")
        return _by_dataset_ratio_clients(ordered, client_count, ratio, rng)
    if ratio is not None:
        raise DomainError("invalid_input", "Dirichlet 分布只使用 Alpha，不使用保留比例")
    if alpha is None or not math.isfinite(alpha) or alpha <= 0:
        raise DomainError("invalid_input", "Dirichlet 分布的 Alpha 需大于 0")
    return _dirichlet_clients(
        names,
        _required_client_count(client_count),
        alpha,
        seed,
        min_client_size,
    )


def _reject_extra_parameters(method: str, ratio: float | None, alpha: float | None) -> None:
    if ratio is not None or alpha is not None:
        raise DomainError("invalid_input", f"生成方式 {method} 不使用保留比例或 Alpha")


def _required_client_count(client_count: int | None) -> int:
    if type(client_count) is not int or client_count < 2:
        raise DomainError("invalid_input", "至少需要两个客户端")
    return client_count


def _partition_sizes(total: int, client_count: int) -> list[int]:
    if total < client_count:
        raise DomainError("invalid_input", "基础划分的训练成员少于客户端数量")
    base, remainder = divmod(total, client_count)
    return [base + (1 if index < remainder else 0) for index in range(client_count)]


def _random_clients(
    names: list[str], client_count: int, rng: random.Random
) -> list[dict[str, Any]]:
    shuffled = list(names)
    rng.shuffle(shuffled)
    sizes = _partition_sizes(len(shuffled), client_count)
    clients: list[dict[str, Any]] = []
    offset = 0
    for index, size in enumerate(sizes, start=1):
        clients.append({"name": f"client-{index}", "files": shuffled[offset : offset + size]})
        offset += size
    return clients


def _groups(
    members: list[FederatedMember],
) -> list[tuple[str, list[str]]]:
    grouped: dict[str, list[str]] = {}
    for member in members:
        if not member.source:
            raise DomainError("invalid_input", "每个训练成员都需要所属数据集")
        grouped.setdefault(member.source, []).append(member.file_name)
    return [(name, sorted(grouped[name])) for name in sorted(grouped)]


def _by_dataset_clients(
    members: list[FederatedMember], client_count: int | None
) -> list[dict[str, Any]]:
    groups = _groups(members)
    if len(groups) < 2:
        raise DomainError("invalid_input", "按数据集生成需要基础划分包含至少两个数据集")
    if client_count is not None and client_count != len(groups):
        raise DomainError(
            "invalid_input",
            "按数据集生成时每个数据集是一个客户端，客户端数量须等于数据集数量",
            details={"datasets": len(groups)},
        )
    return [{"name": name, "files": files} for name, files in groups]


def _by_dataset_ratio_clients(
    members: list[FederatedMember],
    client_count: int | None,
    ratio: float,
    rng: random.Random,
) -> list[dict[str, Any]]:
    groups = _groups(members)
    if len(groups) < 2:
        raise DomainError("invalid_input", "按数据集加比例生成需要基础划分包含至少两个数据集")
    if client_count is not None and client_count != len(groups):
        raise DomainError(
            "invalid_input",
            "按数据集加比例生成时每个数据集是一个客户端，客户端数量须等于数据集数量",
            details={"datasets": len(groups)},
        )

    kept: list[list[str]] = []
    pooled: list[str] = []
    for _, files in groups:
        shuffled = list(files)
        rng.shuffle(shuffled)
        keep_count = math.floor(len(shuffled) * ratio)
        kept.append(shuffled[:keep_count])
        pooled.extend(shuffled[keep_count:])

    assigned = [list(files) for files in kept]
    rng.shuffle(pooled)
    # Give each leftover to the currently smallest client (ties by client order).
    for file_name in pooled:
        target = min(range(len(assigned)), key=lambda index: (len(assigned[index]), index))
        assigned[target].append(file_name)
    return [
        {"name": name, "files": files} for (name, _), files in zip(groups, assigned, strict=True)
    ]


def _dirichlet_weights(rng: random.Random, alpha: float, client_count: int) -> list[float]:
    """Draw Dirichlet(alpha) weights from gamma variates.

    The standard library has no Dirichlet draw; normalised gamma variates give
    the same distribution and stay seed-deterministic.
    """
    draws = [rng.gammavariate(alpha, 1.0) for _ in range(client_count)]
    total = sum(draws)
    if total <= 0:
        return [1 / client_count] * client_count
    return [value / total for value in draws]


def _largest_remainder(weights: list[float], total: int) -> list[int]:
    quotas = [weight * total for weight in weights]
    counts = [math.floor(quota) for quota in quotas]
    remaining = total - sum(counts)
    order = sorted(
        range(len(weights)),
        key=lambda index: (-(quotas[index] - counts[index]), index),
    )
    for index in order[:remaining]:
        counts[index] += 1
    return counts


def _repair_minimum(counts: list[int], minimum: int) -> None:
    if sum(counts) < minimum * len(counts):
        raise DomainError(
            "invalid_input",
            "训练成员不足以让每个客户端达到最少成员数",
            details={"minimum_client_size": minimum, "clients": len(counts)},
        )
    while True:
        receiver = min(range(len(counts)), key=lambda index: (counts[index], index))
        if counts[receiver] >= minimum:
            return
        donor = max(
            (index for index in range(len(counts)) if counts[index] > minimum),
            key=lambda index: (counts[index], -index),
        )
        counts[donor] -= 1
        counts[receiver] += 1


def _dirichlet_clients(
    names: list[str],
    client_count: int,
    alpha: float,
    seed: int,
    min_client_size: int | None,
) -> list[dict[str, Any]]:
    total = len(names)
    if total < client_count:
        raise DomainError("invalid_input", "基础划分的训练成员少于客户端数量")
    if min_client_size is None:
        minimum = min(DIRICHLET_MIN_CLIENT_SIZE, total // client_count)
    else:
        if type(min_client_size) is not int or min_client_size < 1:
            raise DomainError("invalid_input", "最少成员数需为正整数")
        minimum = min_client_size
    if total < minimum * client_count:
        raise DomainError(
            "invalid_input",
            "训练成员不足以让每个客户端达到最少成员数",
            details={"minimum_client_size": minimum, "clients": client_count},
        )

    rng = random.Random(seed)
    counts: list[int] = []
    for _ in range(DIRICHLET_ATTEMPTS):
        weights = _dirichlet_weights(rng, alpha, client_count)
        counts = _largest_remainder(weights, total)
        if min(counts) >= minimum:
            break
    else:
        _repair_minimum(counts, minimum)

    shuffled = list(names)
    rng.shuffle(shuffled)
    clients: list[dict[str, Any]] = []
    offset = 0
    for index, count in enumerate(counts, start=1):
        clients.append(
            {
                "name": f"client-{index}",
                "files": shuffled[offset : offset + count],
            }
        )
        offset += count
    return clients

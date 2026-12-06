"""Validation and content identity of federated split payloads."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Collection, Mapping
from typing import Any

from batteryland.common.errors import DomainError


def content_hash(payload: Mapping[str, Any]) -> str:
    """Return the SHA-256 of a canonical payload without the display name."""
    encoded = json.dumps(
        payload,
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=False,
        allow_nan=False,
    ).encode()
    return hashlib.sha256(encoded).hexdigest()


def validate_payload(payload: Mapping[str, Any], known_files: Collection[str]) -> None:
    """Reject a client partition that is not a disjoint, known train partition."""
    known = set(known_files)
    dataset = payload.get("dataset")
    if not isinstance(dataset, str) or not dataset.strip():
        raise DomainError("invalid_input", "联邦划分需要数据集名称")

    clients = payload.get("clients")
    if not isinstance(clients, list) or len(clients) < 2:
        raise DomainError("invalid_input", "联邦划分至少需要两个客户端")

    names: set[str] = set()
    assigned: dict[str, str] = {}
    for client in clients:
        if not isinstance(client, Mapping):
            raise DomainError("invalid_input", "每个客户端必须是对象")
        name = client.get("name")
        files = client.get("files")
        if not isinstance(name, str) or not name.strip():
            raise DomainError("invalid_input", "每个客户端都需要名称")
        if name in names:
            raise DomainError(
                "invalid_input",
                "客户端名称不能重复",
                details={"client": name},
            )
        names.add(name)
        if not isinstance(files, list) or not files:
            raise DomainError(
                "invalid_input",
                "每个客户端至少需要一个成员",
                details={"client": name},
            )
        for file_name in files:
            if not isinstance(file_name, str) or not file_name:
                raise DomainError(
                    "invalid_input",
                    "客户端成员必须是电池文件名",
                    details={"client": name},
                )
            if file_name not in known:
                raise DomainError(
                    "invalid_input",
                    "联邦成员不是该数据集的已知电池文件",
                    details={"file_name": file_name, "client": name},
                )
            if file_name in assigned:
                raise DomainError(
                    "invalid_input",
                    "每个文件只能属于一个客户端",
                    details={
                        "file_name": file_name,
                        "clients": [assigned[file_name], name],
                    },
                )
            assigned[file_name] = name

    held_out: set[str] = set()
    for partition in ("val", "test"):
        values = payload.get(partition)
        if not isinstance(values, list):
            raise DomainError("invalid_input", f"{partition} 必须是列表")
        for file_name in values:
            if not isinstance(file_name, str) or not file_name:
                raise DomainError(
                    "invalid_input",
                    f"{partition} 必须是电池文件名列表",
                )
            if file_name in assigned:
                raise DomainError(
                    "invalid_input",
                    "客户端成员不能同时出现在验证集或测试集",
                    details={"file_name": file_name, "partition": partition},
                )
            held_out.add(file_name)

    outside = held_out - known
    if outside:
        raise DomainError(
            "invalid_input",
            "验证集或测试集中有该数据集未知的电池文件",
            details={"file_names": sorted(outside)},
        )

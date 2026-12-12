"""Use cases for generating and browsing federated client partitions."""

from __future__ import annotations

import secrets
import statistics
from collections.abc import Sequence
from pathlib import PurePosixPath
from uuid import uuid4

from batteryland.audit.record import OperationLogEntry, record_operation
from batteryland.common.errors import DomainError
from batteryland.datasets.batteries.reading.labels import DatasetLabelResolver
from batteryland.datasets.federated.generation import FederatedMember, generate_clients
from batteryland.datasets.federated.validation import content_hash, validate_payload
from batteryland.datasets.splits.service import SplitService
from batteryland.db.contracts import Record, UnitOfWorkFactory

MAX_SEED = 2**32


class FederatedSplitService:
    def __init__(
        self,
        units: UnitOfWorkFactory,
        splits: SplitService,
        labels: DatasetLabelResolver,
    ) -> None:
        self.units = units
        self.splits = splits
        self.labels = labels

    def create(self, body: Record) -> Record:
        prepared = self._prepare(body)
        with self.units() as unit:
            existing = unit.federated_splits.find_by_content_hash(prepared["content_hash"])
            if existing is not None:
                return existing
            record = unit.federated_splits.add(
                str(uuid4()),
                name=prepared["name"],
                dataset=prepared["dataset"],
                base_split_id=prepared["base_split_id"],
                base_split_version=prepared["base_split_version"],
                content_hash=prepared["content_hash"],
                payload=prepared["payload"],
                method=prepared["method"],
                seed=prepared["seed"],
                client_count=prepared["client_count"],
                ratio=prepared["ratio"],
                alpha=prepared["alpha"],
            )
            record_operation(
                unit,
                OperationLogEntry(
                    category="federated_split",
                    action="创建联邦划分",
                    target_kind="federated_split",
                    target_id=record["id"],
                    target_name=prepared["name"],
                    summary=f"创建联邦划分「{prepared['name']}」",
                    detail={
                        "dataset": prepared["dataset"],
                        "method": prepared["method"],
                        "client_count": prepared["client_count"],
                    },
                ),
            )
            return record

    def preview(self, body: Record) -> Record:
        prepared = self._prepare(body, require_name=False)
        records: dict[str, Record] = prepared["records"]
        aliases: dict[str, str] = prepared["root_aliases"]
        clients = [
            self._client_statistics(client, records, aliases)
            for client in prepared["payload"]["clients"]
        ]
        return {
            "dataset": prepared["dataset"],
            "method": prepared["method"],
            "seed": prepared["seed"],
            "client_count": prepared["client_count"],
            "ratio": prepared["ratio"],
            "alpha": prepared["alpha"],
            "clients": clients,
            "val_count": len(prepared["payload"]["val"]),
            "test_count": len(prepared["payload"]["test"]),
        }

    def get(self, identity: str) -> Record:
        with self.units() as unit:
            return unit.federated_splits.get(identity)

    def list(self, query: str | None, page: int, page_size: int) -> Record:
        with self.units() as unit:
            return unit.federated_splits.list(query, page, page_size)

    def members(
        self,
        identity: str,
        client_name: str,
        query: str | None,
        page: int,
        page_size: int,
    ) -> Record:
        split = self.get(identity)
        client = next(
            (item for item in split["payload"]["clients"] if item["name"] == client_name), None
        )
        if client is None:
            raise DomainError("not_found", "未找到该客户端")
        source_ids = self._base_source_ids(split)
        with self.units() as unit:
            return unit.federated_splits.members(
                source_ids, client["files"], query, page, page_size
            )

    def delete(self, identity: str) -> Record:
        with self.units() as unit:
            record = unit.federated_splits.get(identity)
            unit.federated_splits.delete(identity)
            record_operation(
                unit,
                OperationLogEntry(
                    category="federated_split",
                    action="删除联邦划分",
                    target_kind="federated_split",
                    target_id=identity,
                    target_name=record["name"],
                    summary=f"删除联邦划分「{record['name']}」",
                    detail={"client_count": record["client_count"]},
                ),
            )
        return {"deleted": True}

    def execution_binding(self, identity: str) -> Record:
        """Resolve one immutable federated split into execution documents.

        A federated split stores only file names; execution needs the indexed
        battery rows (for the data pool and label metadata) and the shared
        val/test partitions.  The returned ``provider_split`` is the union
        document the ordinary managed-split materializer publishes, while
        ``clients`` carries each client's own split document with the shared
        val/test partitions attached.
        """
        split = self.get(identity)
        payload = split["payload"]
        clients = payload["clients"]
        val = payload["val"]
        test = payload["test"]
        names = [name for client in clients for name in client["files"]] + list(val) + list(test)
        if len(names) != len(set(names)):
            raise DomainError(
                "conflict", "This federated split repeats a battery file across partitions"
            )
        source_ids = self._base_source_ids(split)
        with self.units() as unit:
            rows = unit.resources.find_batteries_by_names(names)
            if source_ids is not None:
                allowed = set(source_ids)
                rows = [row for row in rows if row["source_id"] in allowed]
            sources = unit.resources.get_sources(sorted({row["source_id"] for row in rows}))
        by_name: dict[str, list[Record]] = {}
        for row in rows:
            by_name.setdefault(row["file_name"], []).append(row)
        missing = [name for name in names if not by_name.get(name)]
        if missing:
            raise DomainError(
                "integration_precondition_failed",
                "Federated split members are missing or unavailable",
                details={"file_names": sorted(set(missing))},
            )
        duplicated = sorted(name for name in names if len(by_name[name]) > 1)
        if duplicated:
            raise DomainError(
                "conflict",
                "Federated split file names span multiple data sources",
                details={"file_names": duplicated},
            )
        members = [by_name[name][0] for name in names]
        dataset = payload["dataset"]
        provider_split = {
            "dataset": dataset,
            "train": [name for client in clients for name in client["files"]],
            "val": list(val),
            "test": list(test),
        }
        return {
            "ref": {"federated_id": identity},
            "federated_split_id": identity,
            "payload": payload,
            "provider_split": provider_split,
            "sources": list(sources.values()),
            "members": [
                {
                    "id": member["id"],
                    "source_id": member["source_id"],
                    "root_alias": member["root_alias"],
                    "file_name": member["file_name"],
                    "relative_key": member["relative_key"],
                }
                for member in members
            ],
            "clients": [
                {
                    "name": client["name"],
                    "files": list(client["files"]),
                    "provider_split": {
                        "dataset": dataset,
                        "train": list(client["files"]),
                        "val": list(val),
                        "test": list(test),
                    },
                }
                for client in clients
            ],
        }

    def _base_source_ids(self, split: Record) -> Sequence[str] | None:
        if not split["base_split_id"] or split["base_split_version"] is None:
            return None
        try:
            base = self.splits.get(split["base_split_id"], split["base_split_version"])
        except DomainError as exc:
            if exc.symbol != "not_found":
                raise
            return None
        return [source["id"] for source in base["sources"]]

    def _prepare(self, body: Record, *, require_name: bool = True) -> Record:
        # A preview is tried before the split is named, so only a create needs one.
        name = str(body.get("name", "")).strip()
        if require_name and not name:
            raise DomainError("invalid_input", "请填写联邦划分名称")
        base = self.splits.get(str(body["base_split_id"]), body["base_split_version"])
        if not base.get("execution_ready"):
            raise DomainError("conflict", "基础划分暂不可用")
        base_payload = base["payload"]
        sources = {source["id"]: source for source in base["sources"]}
        member_ids = [
            member for partition in ("train", "val", "test") for member in base_payload[partition]
        ]
        with self.units() as unit:
            records = unit.resources.get_batteries(member_ids)
        if len(records) != len(member_ids):
            raise DomainError("storage_corrupt", "基础划分引用了不存在的电池记录")
        by_id = {record["id"]: record for record in records}

        try:
            train = [
                FederatedMember(
                    file_name=by_id[member]["file_name"],
                    source=sources[by_id[member]["source_id"]]["name"],
                )
                for member in base_payload["train"]
            ]
            val = [by_id[member]["file_name"] for member in base_payload["val"]]
            test = [by_id[member]["file_name"] for member in base_payload["test"]]
        except KeyError as exc:
            raise DomainError("storage_corrupt", "基础划分含有未标注版本的数据源") from exc

        seed = body.get("seed")
        if seed is None:
            seed = secrets.randbits(32)
        if type(seed) is not int or not 0 <= seed < MAX_SEED:
            raise DomainError("invalid_input", "随机种子需在 0 到 2**32-1 之间")

        clients = generate_clients(
            train,
            method=body["method"],
            client_count=body.get("client_count"),
            ratio=body.get("ratio"),
            alpha=body.get("alpha"),
            seed=seed,
        )
        payload: Record = {
            "dataset": base_payload["dataset_name"],
            "clients": clients,
            "val": val,
            "test": test,
        }
        known_files = {record["file_name"] for record in records}
        validate_payload(payload, known_files)
        return {
            "name": name,
            "dataset": payload["dataset"],
            "base_split_id": base["id"],
            "base_split_version": base["version"],
            "method": body["method"],
            "seed": seed,
            "client_count": len(clients),
            "ratio": body.get("ratio"),
            "alpha": body.get("alpha"),
            "payload": payload,
            "content_hash": content_hash(payload),
            "records": {record["file_name"]: record for record in records},
            "root_aliases": {source["id"]: source["root_alias"] for source in sources.values()},
        }

    def _client_statistics(
        self,
        client: Record,
        records: dict[str, Record],
        aliases: dict[str, str],
    ) -> Record:
        labels: list[float] = []
        for file_name in client["files"]:
            record = records[file_name]
            folder = PurePosixPath(record["relative_key"]).parent.name
            value = self.labels.label(aliases.get(record["source_id"]), folder, file_name)
            if value is not None:
                labels.append(float(value))
        return {
            "name": client["name"],
            "member_count": len(client["files"]),
            "labelled_count": len(labels),
            "labels": {
                "minimum": min(labels) if labels else None,
                "median": statistics.median(labels) if labels else None,
                "maximum": max(labels) if labels else None,
            },
        }

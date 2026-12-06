"""Use cases for generating and browsing federated client partitions."""

from __future__ import annotations

import secrets
import statistics
from collections.abc import Sequence
from pathlib import PurePosixPath
from uuid import uuid4

from batteryland.common.errors import DomainError
from batteryland.datasets.analysis.labels import DatasetLabelResolver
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
            return unit.federated_splits.add(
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
            raise DomainError("not_found", "Federated client not found")
        source_ids = self._base_source_ids(split)
        with self.units() as unit:
            return unit.federated_splits.members(
                source_ids, client["files"], query, page, page_size
            )

    def delete(self, identity: str) -> Record:
        with self.units() as unit:
            unit.federated_splits.get(identity)
            unit.federated_splits.delete(identity)
        return {"deleted": True}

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
            raise DomainError("invalid_input", "Federated split name is required")
        base = self.splits.get(str(body["base_split_id"]), body["base_split_version"])
        if not base.get("execution_ready"):
            raise DomainError("conflict", "The base split is not ready to use")
        base_payload = base["payload"]
        sources = {source["id"]: source for source in base["sources"]}
        member_ids = [
            member for partition in ("train", "val", "test") for member in base_payload[partition]
        ]
        with self.units() as unit:
            records = unit.resources.get_batteries(member_ids)
        if len(records) != len(member_ids):
            raise DomainError(
                "storage_corrupt", "The base split references missing battery records"
            )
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
            raise DomainError(
                "storage_corrupt", "The base split has an unversioned member source"
            ) from exc

        seed = body.get("seed")
        if seed is None:
            seed = secrets.randbits(32)
        if type(seed) is not int or not 0 <= seed < MAX_SEED:
            raise DomainError("invalid_input", "A seed between 0 and 2**32-1 is required")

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

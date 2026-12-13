import hashlib
import json
from collections.abc import Sequence
from typing import cast
from uuid import NAMESPACE_URL, uuid4, uuid5

from batteryland.audit.record import OperationLogEntry, record_operation
from batteryland.common.errors import DomainError
from batteryland.common.file_contracts import SourceFiles
from batteryland.datasets.splits import merge as merge_rules
from batteryland.datasets.splits import payload as payload_builder
from batteryland.datasets.splits import resolution
from batteryland.datasets.splits.rules import PARTITIONS
from batteryland.db.contracts import Record, UnitOfWork, UnitOfWorkFactory
from batteryland.db.documents.contracts import DocumentStore
from batteryland.providers.data_formats import ProviderDataFormats, SplitManifest


class SplitService:
    def __init__(
        self,
        units: UnitOfWorkFactory,
        documents: DocumentStore,
        files: SourceFiles | None = None,
        formats: ProviderDataFormats | None = None,
    ) -> None:
        self.units = units
        self.documents = documents
        self.files = files
        self.formats = formats

    def create(self, body: Record) -> Record:
        identity = str(uuid4())
        with self.units() as unit:
            payload = payload_builder.build(unit, body)
            counts = {name: len(payload[name]) for name in PARTITIONS}
            ready, resolution_value = payload_builder.readiness(
                counts, payload_builder.duplicate_name_resolution(unit, payload)
            )
            payload.update(
                origin="created",
                execution_ready=ready,
                counts=counts,
                resolution=resolution_value,
            )
            statistics = payload_builder.statistics(unit, payload)
        return self._publish_new(
            identity,
            body["name"],
            payload,
            counts,
            resolution_value,
            ready,
            statistics,
            action="创建数据集",
            summary=f"创建数据集「{body['name']}」",
            detail={"revision": 1, "counts": counts},
        )

    def _publish_new(
        self,
        identity: str,
        display_name: str,
        payload: Record,
        counts: Record,
        resolution_value: Record,
        execution_ready: bool,
        statistics: Record,
        *,
        action: str,
        summary: str,
        detail: Record,
    ) -> Record:
        """Persist a new split version shared by creation and merging."""
        with self.documents.write_lock():
            document = self.documents.publish("split", identity, 1, payload)
            with self.units() as unit:
                unit.documents.add(document)
                header = unit.splits.add(
                    identity,
                    display_name,
                    document.id,
                    payload["sources"],
                    counts,
                    resolution_value,
                    execution_ready=execution_ready,
                    logical_dataset_id=payload.get("logical_dataset_id"),
                )
                unit.splits.add_members(
                    document.id, {partition: payload[partition] for partition in PARTITIONS}
                )
                unit.splits.add_statistics(document.id, statistics)
                record_operation(
                    unit,
                    OperationLogEntry(
                        category="dataset",
                        action=action,
                        target_kind="split",
                        target_id=identity,
                        target_name=display_name,
                        summary=summary,
                        detail=detail,
                    ),
                )
        return payload_builder.view(header, 1, payload, statistics)

    def preview(self, body: Record) -> Record:
        with self.units() as unit:
            payload = payload_builder.build(unit, body)
            counts = {name: len(payload[name]) for name in PARTITIONS}
            ready, resolution_value = payload_builder.readiness(
                counts, payload_builder.duplicate_name_resolution(unit, payload)
            )
        return {
            "source_revisions": {
                source["source_id"]: source["source_revision"] for source in payload["sources"]
            },
            "counts": {"all": sum(counts.values()), **counts},
            "execution_ready": ready,
            "resolution": resolution_value,
        }

    def preview_merge(self, body: Record) -> Record:
        with self.units() as unit:
            plan = self._merge_plan(unit, body["sources"])
        counts = plan["counts"]
        return {
            "sources": plan["sources"],
            "counts": {"all": sum(counts.values()), **counts},
            "conflicts": plan["conflicts"],
            "execution_ready": plan["execution_ready"],
            "resolution": plan["resolution"],
        }

    def merge(self, body: Record) -> Record:
        identity = str(uuid4())
        with self.units() as unit:
            plan = self._merge_plan(unit, body["sources"])
            counts = plan["counts"]
            payload = {
                "dataset_name": body["name"],
                "logical_dataset_id": None,
                "sources": plan["source_snapshots"],
                **plan["partitions"],
                "method": "manual",
                "seed": None,
                "algorithm_version": "merge-v1",
                "parameters": {},
                "origin": "created",
                "execution_ready": plan["execution_ready"],
                "counts": counts,
                "resolution": plan["resolution"],
                "merged_from": plan["merged_from"],
            }
            statistics = payload_builder.statistics(unit, payload)
        return self._publish_new(
            identity,
            body["name"],
            payload,
            counts,
            plan["resolution"],
            plan["execution_ready"],
            statistics,
            action="合并数据集",
            summary=f"合并数据集「{body['name']}」",
            detail={"revision": 1, "counts": counts, "merged_from": plan["merged_from"]},
        )

    def _merge_plan(self, unit: UnitOfWork, specifications: Sequence[Record]) -> Record:
        if not specifications:
            raise DomainError("invalid_input", "Select at least one dataset to merge")
        if len(specifications) > merge_rules.MERGE_SOURCE_LIMIT:
            raise DomainError(
                "invalid_input", f"Merge at most {merge_rules.MERGE_SOURCE_LIMIT} datasets"
            )
        identities = [specification["id"] for specification in specifications]
        if len(set(identities)) != len(identities):
            raise DomainError("invalid_input", "A dataset can only be merged once")

        resolved: list[Record] = []
        for specification in specifications:
            identity = specification["id"]
            header = unit.splits.get(identity)
            version = specification.get("version")
            document = (
                unit.documents.get(header["head_document_id"])
                if version is None
                else unit.documents.find("split", identity, version)
            )
            payload = unit.documents.read(document)["payload"]
            partitions = {partition: list(payload.get(partition, [])) for partition in PARTITIONS}
            resolved.append(
                {
                    "id": identity,
                    "version": document.version,
                    "name": payload["dataset_name"],
                    "counts": {partition: len(partitions[partition]) for partition in PARTITIONS},
                    "partitions": partitions,
                    "document_sources": list(payload.get("sources", [])),
                }
            )

        member_ids = [
            member
            for item in resolved
            for partition in PARTITIONS
            for member in item["partitions"][partition]
        ]
        records = {record["id"]: record for record in unit.resources.get_batteries(member_ids)}
        if any(identity not in records for identity in member_ids):
            raise DomainError(
                "storage_corrupt", "Merged dataset references missing battery records"
            )
        source_details: dict[str, Record] = {}
        for record in records.values():
            source_id = record["source_id"]
            if source_id not in source_details:
                source_details[source_id] = unit.resources.get_source(source_id)

        source_documents: list[merge_rules.MergeSourceDocument] = []
        for item in resolved:
            source_documents.append(
                merge_rules.MergeSourceDocument(
                    id=item["id"],
                    version=item["version"],
                    name=item["name"],
                    partitions={
                        partition: [
                            merge_rules.MergeMember(
                                id=member,
                                file_name=records[member]["file_name"],
                                source_id=records[member]["source_id"],
                                source_name=source_details[records[member]["source_id"]]["name"],
                            )
                            for member in item["partitions"][partition]
                        ]
                        for partition in PARTITIONS
                    },
                )
            )

        merged = merge_rules.merge_sources(source_documents)
        partitions: Record = {
            partition: list(merged["partitions"][partition]) for partition in PARTITIONS
        }
        counts = {partition: len(partitions[partition]) for partition in PARTITIONS}
        ready, resolution_value = payload_builder.readiness(
            counts, payload_builder.duplicate_name_resolution(unit, partitions)
        )

        snapshots: dict[str, Record] = {}
        for item in resolved:
            for snapshot in item["document_sources"]:
                snapshots.setdefault(snapshot["source_id"], snapshot)
        for source_id, source in source_details.items():
            snapshots.setdefault(
                source_id,
                {
                    "source_id": source_id,
                    "source_revision": source["revision"],
                    "include_all": False,
                },
            )
        return {
            "sources": [
                {
                    "id": item["id"],
                    "version": item["version"],
                    "name": item["name"],
                    "counts": item["counts"],
                }
                for item in resolved
            ],
            "merged_from": [
                {"id": item["id"], "version": item["version"], "name": item["name"]}
                for item in resolved
            ],
            "partitions": partitions,
            "conflicts": merged["conflicts"],
            "counts": counts,
            "execution_ready": ready,
            "resolution": resolution_value,
            "source_snapshots": list(snapshots.values()),
        }

    def update(self, identity: str, body: Record, revision: int) -> Record:
        with self.units() as unit:
            old = unit.splits.get(identity)
            if old["revision"] != revision:
                raise DomainError("conflict", "Split revision has changed")
            if old["read_only"]:
                raise DomainError("conflict", "Built-in training datasets are read-only")
            previous = unit.documents.read(unit.documents.get(old["head_document_id"]))["payload"]
            payload = payload_builder.build(unit, body)
            if previous.get("merged_from"):
                payload["merged_from"] = previous["merged_from"]
            counts = {name: len(payload[name]) for name in PARTITIONS}
            ready, resolution_value = payload_builder.readiness(
                counts, payload_builder.duplicate_name_resolution(unit, payload)
            )
            payload.update(
                origin="imported" if old["origin"] == "imported" else "created",
                execution_ready=ready,
                counts=counts,
                resolution=resolution_value,
            )
            statistics = payload_builder.statistics(unit, payload)
        with self.documents.write_lock():
            document = self.documents.publish("split", identity, revision + 1, payload)
            with self.units() as unit:
                unit.documents.add(document)
                header = unit.splits.update(
                    identity,
                    revision,
                    body["name"],
                    document.id,
                    payload["sources"],
                    counts,
                    resolution_value,
                    ready,
                    logical_dataset_id=payload.get("logical_dataset_id"),
                )
                unit.splits.add_members(document.id, {name: payload[name] for name in PARTITIONS})
                unit.splits.add_statistics(document.id, statistics)
                record_operation(
                    unit,
                    OperationLogEntry(
                        category="dataset",
                        action="编辑数据集",
                        target_kind="split",
                        target_id=identity,
                        target_name=body["name"],
                        summary=f"编辑数据集「{body['name']}」",
                        detail={"revision": revision + 1, "counts": counts},
                    ),
                )
        return payload_builder.view(header, revision + 1, payload, statistics)

    def get(self, identity: str, version: int | None = None) -> Record:
        with self.units() as unit:
            header = unit.splits.get(identity)
            document = (
                unit.documents.get(header["head_document_id"])
                if version is None
                else unit.documents.find("split", identity, version)
            )
            payload = self.documents.read(document)["payload"]
            header = header | {"sources": unit.splits.sources(document.id)}
            statistics = unit.splits.statistics(document.id)
            is_head = document.version == header["revision"]
            resolution_value = cast(
                Record,
                header["resolution"] if is_head else payload.get("resolution", {}),
            )
            unresolved_members = resolution_value.get("manifest_missing") or any(
                issue.get("status") in {"missing", "ambiguous", "duplicate_member"}
                for issue in resolution_value.get("issues", [])
            )
            if statistics is None and not unresolved_members:
                statistics = payload_builder.statistics(unit, payload)
                unit.splits.add_statistics(document.id, statistics)
        return payload_builder.view(header, document.version, payload, statistics)

    def list(
        self,
        source_ids: Sequence[str] | None,
        logical_dataset_id: str | None,
        q: str | None,
        page: int,
        page_size: int,
    ) -> Record:
        with self.units() as unit:
            result = unit.splits.list_splits(
                list(source_ids) if source_ids is not None else None,
                logical_dataset_id,
                q,
                page,
                page_size,
            )
        for item in result["items"]:
            item.pop("head_document_id")
        return result

    def members(
        self,
        identity: str,
        version: int | None,
        partition: str | None,
        query: str | None,
        page: int,
        page_size: int,
    ) -> Record:
        with self.units() as unit:
            header = unit.splits.get(identity)
            document = (
                unit.documents.get(header["head_document_id"])
                if version is None
                else unit.documents.find("split", identity, version)
            )
            return unit.splits.members(document.id, partition, query, page, page_size)

    def export(self, identity: str, version: int | None = None) -> Record:
        split = self.get(identity, version)
        payload = split["payload"]
        if "provider_split" in payload:
            return payload["provider_split"]
        with self.units() as unit:
            records = unit.resources.get_batteries(
                [member for name in PARTITIONS for member in payload[name]]
            )
        names = {record["id"]: record["file_name"] for record in records}
        return {
            "dataset": payload["dataset_name"],
            **{name: [names[member] for member in payload[name]] for name in PARTITIONS},
        }

    def execution_binding(self, identity: str, version: int | None = None) -> Record:
        with self.units() as unit:
            header = unit.splits.get(identity)
            document = (
                unit.documents.get(header["head_document_id"])
                if version is None
                else unit.documents.find("split", identity, version)
            )
            payload = self.documents.read(document)["payload"]
            is_head = document.version == header["revision"]
            execution_ready = (
                header["execution_ready"] if is_head else payload.get("execution_ready", True)
            )
            resolution_value = (
                header["resolution"] if is_head else payload.get("resolution", header["resolution"])
            )
            if not execution_ready:
                raise DomainError(
                    "conflict",
                    "This training dataset is not ready to run",
                    details={"resolution": resolution_value},
                )
            member_ids = [member for name in PARTITIONS for member in payload[name]]
            batteries = unit.resources.get_batteries(member_ids)
            if len(batteries) != len(member_ids):
                raise DomainError("storage_corrupt", "Split references missing battery records")
            duplicate_issues = payload_builder.duplicate_name_issues(
                [battery["file_name"] for battery in batteries]
            )
            if duplicate_issues:
                raise DomainError(
                    "conflict",
                    "This training dataset cannot disambiguate identical file names",
                    details={"resolution": {"issues": duplicate_issues}},
                )

            sources = {item["id"]: item for item in unit.splits.sources(document.id)}
            members = []
            for battery in batteries:
                source = sources.get(battery["source_id"])
                if source is None:
                    raise DomainError("storage_corrupt", "Split member source is not versioned")
                members.append(battery | {"root_alias": source["root_alias"]})

            names = {battery["id"]: battery["file_name"] for battery in batteries}
            provider_split = payload.get("provider_split") or {
                "dataset": payload["dataset_name"],
                **{name: [names[member] for member in payload[name]] for name in PARTITIONS},
            }
            return {
                "split_id": identity,
                "split_version": document.version,
                "split_document_id": document.id,
                "name": payload["dataset_name"],
                "sources": list(sources.values()),
                "members": members,
                "provider_split": provider_split,
            }

    def preview_import(self, content: bytes, member_bindings: Record | None = None) -> Record:
        manifest = resolution.read_manifest(self.formats, content)
        with self.units() as unit:
            if unit.catalog.status()["state"] == "running":
                raise DomainError(
                    "conflict", "The asset catalog is syncing; retry after it finishes"
                )
            resolved = resolution.resolve_manifest(
                unit, manifest, member_bindings, files=self.files
            )
        return {
            "name": resolved["name"],
            "counts": resolved["counts"],
            "resolution": resolved["resolution"],
            "execution_ready": resolved["execution_ready"],
        }

    def import_document(self, content: bytes, member_bindings: Record | None = None) -> Record:
        manifest = resolution.read_manifest(self.formats, content)
        with self.units() as unit:
            if unit.catalog.status()["state"] == "running":
                raise DomainError(
                    "conflict", "The asset catalog is syncing; retry after it finishes"
                )
            resolved = resolution.resolve_manifest(
                unit, manifest, member_bindings, files=self.files
            )
            if not resolved["execution_ready"]:
                raise DomainError(
                    "invalid_input",
                    "Imported training dataset has unresolved members or empty partitions",
                    details={
                        "resolution": resolved["resolution"],
                        "counts": resolved["counts"],
                    },
                )
            payload = {
                "dataset_name": resolved["name"],
                "logical_dataset_id": None,
                "sources": resolved["sources"],
                **resolved["partitions"],
                "method": "manual",
                "seed": None,
                "algorithm_version": "import-v1",
                "parameters": {},
                "origin": "imported",
                "execution_ready": True,
                "counts": resolved["counts"],
                "resolution": resolved["resolution"],
            }
            statistics = payload_builder.statistics(unit, payload)
        identity = str(uuid4())
        with self.documents.write_lock():
            document = self.documents.publish("split", identity, 1, payload)
            with self.units() as unit:
                unit.documents.add(document)
                header = unit.splits.add(
                    identity,
                    resolved["name"],
                    document.id,
                    resolved["sources"],
                    resolved["counts"],
                    resolved["resolution"],
                    origin="imported",
                    execution_ready=True,
                )
                unit.splits.add_members(document.id, resolved["partitions"])
                unit.splits.add_statistics(document.id, statistics)
                record_operation(
                    unit,
                    OperationLogEntry(
                        category="dataset",
                        action="导入数据集",
                        target_kind="split",
                        target_id=identity,
                        target_name=resolved["name"],
                        summary=f"导入数据集「{resolved['name']}」",
                        detail={"revision": 1, "counts": resolved["counts"]},
                    ),
                )
        return payload_builder.view(header, 1, payload, statistics)

    def sync_provider_manifests(self, manifests: Sequence[SplitManifest]) -> None:
        seen_refs: set[str] = set()
        for source in manifests:
            source_ref = source.source_ref
            manifest = source.document()
            content = (
                source.content
                or json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode()
            )
            root_alias = source.root_alias
            with self.units() as unit:
                resolved = resolution.resolve_manifest(
                    unit, manifest, root_alias=root_alias, files=self.files
                )
            payload = payload_builder.provider_payload(manifest, resolved)
            digest_input = json.dumps(
                {
                    "manifest": hashlib.sha256(content).hexdigest(),
                    "partitions": resolved["partitions"],
                    "resolution": resolved["resolution"],
                    "sources": resolved["sources"],
                },
                sort_keys=True,
                separators=(",", ":"),
            ).encode()
            source_hash = hashlib.sha256(digest_input).hexdigest()
            identity = str(uuid5(NAMESPACE_URL, f"batteryland:provider-split:{source_ref}"))
            with self.units() as unit:
                current = unit.splits.get_by_source_ref(source_ref)
            changed = current is None or current["source_hash"] != source_hash
            version = current["revision"] + 1 if current else 1
            if changed:
                with self.units() as unit:
                    statistics = (
                        payload_builder.statistics(unit, payload)
                        if resolved["execution_ready"]
                        else None
                    )
                with self.documents.write_lock():
                    document = self.documents.publish("split", identity, version, payload)
                    with self.units() as unit:
                        unit.documents.add(document)
                        unit.splits.sync_builtin(
                            identity,
                            resolved["name"],
                            source_ref,
                            source_hash,
                            document.id,
                            resolved["sources"],
                            resolved["partitions"],
                            resolved["counts"],
                            resolved["resolution"],
                            resolved["execution_ready"],
                            statistics,
                        )
            else:
                with self.units() as unit:
                    unit.splits.sync_builtin(
                        identity,
                        resolved["name"],
                        source_ref,
                        source_hash,
                        current["head_document_id"],
                        resolved["sources"],
                        resolved["partitions"],
                        resolved["counts"],
                        resolved["resolution"],
                        resolved["execution_ready"],
                        None,
                    )
            seen_refs.add(source_ref)
        with self.units() as unit:
            unit.splits.mark_missing_builtins(seen_refs)

    def delete(self, identity: str) -> Record:
        with self.units() as unit:
            record = unit.splits.get(identity)
            if record["read_only"]:
                raise DomainError("conflict", "Built-in training datasets cannot be deleted")
            if unit.splits.referenced_by_federated_split(identity):
                raise DomainError("resource_in_use", "Split is referenced by a federated split")
            unit.splits.delete(identity)
            record_operation(
                unit,
                OperationLogEntry(
                    category="dataset",
                    action="删除数据集",
                    target_kind="split",
                    target_id=identity,
                    target_name=record["name"],
                    summary=f"删除数据集「{record['name']}」",
                    detail={"revision": record["revision"]},
                ),
            )
        return {"deleted": True}

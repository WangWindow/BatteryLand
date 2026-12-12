"""Component catalog lifecycle: upload, source, state, update and delete."""

import hashlib
from pathlib import Path

from batteryland.audit.record import OperationLogEntry, record_operation
from batteryland.common.errors import DomainError
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.experiments.artifacts.service import ArtifactService
from batteryland.experiments.components.references import component_references
from batteryland.experiments.components.repository import state_name
from batteryland.providers.interface import TrainingProvider

DISABLED = "disabled"
DELETED = "deleted"
ENABLED = "enabled"
PROVIDER_ORIGINS = frozenset({"provider", "batteryland"})


class ComponentService:
    def __init__(
        self,
        units: UnitOfWorkFactory,
        provider: TrainingProvider,
        artifacts: ArtifactService,
        *,
        runtime_root: Path,
        provider_root: Path,
    ) -> None:
        self.units = units
        self.provider = provider
        self.artifacts = artifacts
        self.runtime_root = runtime_root
        self.provider_root = provider_root

    def catalog(self, scope: str | None = None) -> list[Record]:
        return self._enrich(self.artifacts.components(scope))

    def schema(self, scope: str, name: str) -> Record:
        return self.artifacts.schema(scope, name)

    def upload(self, scope: str, filename: str, content: bytes) -> Record:
        uploaded = self.artifacts.upload_component(scope, filename, content)
        names = {(item["scope"], item["type"]) for item in uploaded["components"]}
        with self.units() as unit:
            # A hard-deleted uploaded type can be installed again; its tombstone
            # does not apply to the fresh source.
            unit.components.clear(names)
        records = self.catalog(scope)
        return uploaded | {
            "components": [item for item in records if (item["scope"], item["type"]) in names]
        }

    def source(self, scope: str, name: str) -> Record:
        record = self._find(scope, name)
        if record is None:
            raise DomainError("not_found", "Component not found")
        relative = self._relative_path(record)
        path = self._source_path(record, relative)
        if path.is_symlink() or not path.is_file():
            raise DomainError("not_found", "Component source is unavailable")
        try:
            content = path.read_bytes()
            source = content.decode("utf-8")
        except (OSError, UnicodeDecodeError) as exc:
            raise DomainError("storage_corrupt", "Component source cannot be read") from exc
        return {
            "scope": record["scope"],
            "type": record["type"],
            "origin": record["origin"],
            "state": record["state"],
            "file_name": path.name,
            "source": source,
            "source_hash": hashlib.sha256(content).hexdigest(),
        }

    def set_state(self, scope: str, name: str, state: str) -> Record:
        if state not in {ENABLED, DISABLED}:
            raise DomainError("invalid_input", "Component state must be enabled or disabled")
        record = self._find(scope, name)
        if record is None:
            raise DomainError("not_found", "Component not found")
        if record["state"] == DELETED:
            raise DomainError(
                "conflict", "A deleted component must be restored before changing its state"
            )
        with self.units() as unit:
            unit.components.set_state(
                record["scope"], record["type"], disabled=state == DISABLED, deleted=False
            )
            action = "禁用组件" if state == DISABLED else "启用组件"
            record_operation(
                unit,
                OperationLogEntry(
                    category="component",
                    action=action,
                    target_kind="component",
                    target_id=record["id"],
                    target_name=record["type"],
                    summary=f"{action}「{record['scope']}:{record['type']}」",
                    detail={"scope": record["scope"], "origin": record["origin"]},
                ),
            )
        return self._require(record["scope"], record["type"])

    def delete(self, scope: str, name: str) -> Record:
        record = self._find(scope, name)
        if record is None:
            raise DomainError("not_found", "Component not found")
        if record["state"] == DELETED:
            raise DomainError("conflict", "Component is already deleted")
        targets = [record]
        if record["origin"] == "uploaded":
            relative = self._relative_path(record)
            targets = [
                value
                for value in self.artifacts.components(record["scope"])
                if value["origin"] == "uploaded" and self._relative_path(value) == relative
            ]
            self.provider.delete_uploaded(relative)
        with self.units() as unit:
            for target in targets:
                unit.components.set_state(
                    target["scope"], target["type"], disabled=False, deleted=True
                )
            record_operation(
                unit,
                OperationLogEntry(
                    category="component",
                    action="删除组件",
                    target_kind="component",
                    target_id=record["id"],
                    target_name=record["type"],
                    summary=f"删除组件「{record['scope']}:{record['type']}」",
                    detail={"scope": record["scope"], "origin": record["origin"]},
                ),
            )
        current = self._find(record["scope"], record["type"])
        if current is not None:
            return current
        # Uploaded sources disappear from the catalog after their file is removed;
        # still return the tombstone so the caller sees the final state.
        return record | {
            "state": DELETED,
            "referenced_by": self._reference_count(record["scope"], record["type"]),
        }

    def restore(self, scope: str, name: str) -> Record:
        record = self._find(scope, name)
        if record is None:
            with self.units() as unit:
                state = unit.components.state(scope, name)
            if state is not None and state["deleted"]:
                raise DomainError(
                    "conflict",
                    "A deleted uploaded component cannot be restored; upload its source again",
                )
            raise DomainError("not_found", "Component not found")
        if record["state"] != DELETED:
            raise DomainError("conflict", "Component is not deleted")
        if record["origin"] == "uploaded":
            raise DomainError(
                "conflict",
                "A deleted uploaded component cannot be restored; upload its source again",
            )
        with self.units() as unit:
            unit.components.set_state(
                record["scope"], record["type"], disabled=False, deleted=False
            )
            record_operation(
                unit,
                OperationLogEntry(
                    category="component",
                    action="恢复组件",
                    target_kind="component",
                    target_id=record["id"],
                    target_name=record["type"],
                    summary=f"恢复组件「{record['scope']}:{record['type']}」",
                    detail={"scope": record["scope"], "origin": record["origin"]},
                ),
            )
        return self._require(record["scope"], record["type"])

    def update(self, scope: str, name: str, filename: str, content: bytes) -> Record:
        record = self._find(scope, name)
        if record is None:
            raise DomainError("not_found", "Component not found")
        if record["origin"] != "uploaded":
            raise DomainError("invalid_input", "Only uploaded components can be updated")
        if record["state"] == DELETED:
            raise DomainError("conflict", "A deleted component cannot be updated")
        self.provider.update(record["scope"], record["type"], filename, content)
        return self._require(record["scope"], record["type"])

    def limitations(self, config: Record) -> list[str]:
        return [detail["code"] for detail in self.limitation_details(config)]

    def limitation_details(self, config: Record) -> list[Record]:
        references = component_references(config)
        if not references:
            return []
        with self.units() as unit:
            states = unit.components.states_for(references)
        details: list[Record] = []
        for scope, name in references:
            state = state_name(states.get((scope, name)))
            if state == ENABLED:
                continue
            if state == DELETED:
                code = "component_deleted"
                message = (
                    f"Component {scope}:{name} was deleted; restore it or choose another component"
                )
            else:
                code = "component_disabled"
                message = f"Component {scope}:{name} is disabled; enable it before running"
            details.append({"code": code, "message": message, "scope": scope, "type": name})
        return details

    def blocked(self, config: Record) -> Record | None:
        details = self.limitation_details(config)
        return details[0] if details else None

    def _enrich(self, values: list[Record], *, include_hidden: bool = False) -> list[Record]:
        if not values:
            return []
        keys = [(value["scope"], value["type"]) for value in values]
        with self.units() as unit:
            states = unit.components.states_for(keys)
            referenced = unit.components.referenced_by()
        result: list[Record] = []
        for value in values:
            key = (value["scope"], value["type"])
            state = state_name(states.get(key))
            if state == DELETED and value["origin"] == "uploaded" and not include_hidden:
                continue
            result.append(
                value
                | {
                    "state": state,
                    "referenced_by": referenced.get(key, 0),
                }
            )
        return result

    def _find(self, scope: str, name: str) -> Record | None:
        values = self.artifacts.components(scope)
        matching = [value for value in values if value["type"].casefold() == name.casefold()]
        if not matching:
            return None
        enriched = self._enrich(matching, include_hidden=True)
        return enriched[0] if enriched else None

    def _require(self, scope: str, name: str) -> Record:
        record = self._find(scope, name)
        if record is None:
            raise DomainError("not_found", "Component not found")
        return record

    def _reference_count(self, scope: str, name: str) -> int:
        with self.units() as unit:
            return unit.components.referenced_by().get((scope.casefold(), name.casefold()), 0)

    @staticmethod
    def _relative_path(record: Record) -> str:
        reference = record.get("resource_ref")
        if not isinstance(reference, str) or ":" not in reference:
            raise DomainError("storage_corrupt", "Component source reference is invalid")
        return reference.split(":", 1)[1]

    def _source_path(self, record: Record, relative: str) -> Path:
        if record["state"] == DELETED and record["origin"] in PROVIDER_ORIGINS:
            candidate = self.provider_root / relative
            if candidate.is_file() and not candidate.is_symlink():
                return candidate
        return self.runtime_root / relative

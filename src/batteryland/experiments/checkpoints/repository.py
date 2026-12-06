"""Persistence for managed checkpoint bundles and their file identities."""

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from batteryland.common.errors import DomainError
from batteryland.db.contracts import Record
from batteryland.db.models import (
    ArtifactRow,
    CheckpointBundleFileRow,
    CheckpointBundleRow,
    ComponentRow,
    ExperimentRow,
    ValidatedInputRow,
)
from batteryland.experiments.states import ACTIVE_STATES


def file_value(row: CheckpointBundleFileRow) -> Record:
    return {
        "role": row.role,
        "name": row.name,
        "relative_key": row.relative_key,
        "sha256": row.sha256,
        "size": row.size,
    }


def bundle_value(
    row: CheckpointBundleRow,
    files: list[Record],
    component: Record | None,
    experiments: list[Record],
) -> Record:
    return {
        "id": row.id,
        "name": row.name,
        "description": row.description,
        "component_id": row.component_id,
        "model_type": row.model_type,
        "model_params": row.model_params,
        "origin": row.origin,
        "source_experiment_id": row.source_experiment_id,
        "relative_key": row.relative_key,
        "created_at": row.created_at,
        "files": files,
        "component": component,
        "experiments": experiments,
    }


def _component_value(row: ComponentRow | None) -> Record | None:
    if row is None:
        return None
    return {
        "id": row.id,
        "provider_commit": row.provider_commit,
        "scope": row.scope,
        "type": row.type,
        "source_hash": row.source_hash,
    }


class SqlCheckpointRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def _files(self, bundle_id: str) -> list[Record]:
        return [
            file_value(row)
            for row in self.session.scalars(
                select(CheckpointBundleFileRow)
                .where(CheckpointBundleFileRow.bundle_id == bundle_id)
                .order_by(CheckpointBundleFileRow.role)
            )
        ]

    def _references(self, bundle_ids: list[str]) -> dict[str, list[Record]]:
        if not bundle_ids:
            return {}
        latest = (
            select(
                ValidatedInputRow.experiment_id.label("experiment_id"),
                func.max(ValidatedInputRow.version).label("version"),
            )
            .group_by(ValidatedInputRow.experiment_id)
            .subquery()
        )
        rows = self.session.execute(
            select(
                ExperimentRow.id,
                ExperimentRow.name,
                ExperimentRow.state,
                ValidatedInputRow.checkpoint_bundle_id,
            )
            .join(latest, latest.c.experiment_id == ExperimentRow.id)
            .join(
                ValidatedInputRow,
                (ValidatedInputRow.experiment_id == ExperimentRow.id)
                & (ValidatedInputRow.version == latest.c.version),
            )
            .where(ValidatedInputRow.checkpoint_bundle_id.in_(bundle_ids))
            .order_by(ExperimentRow.created_at.desc(), ExperimentRow.id)
        )
        result: dict[str, list[Record]] = {identity: [] for identity in bundle_ids}
        for identity, name, state, bundle_id in rows:
            if bundle_id not in result:
                continue
            result[bundle_id].append({"id": identity, "name": name, "state": state})
        return result

    def _value(self, row: CheckpointBundleRow) -> Record:
        return bundle_value(
            row,
            self._files(row.id),
            _component_value(
                self.session.get(ComponentRow, row.component_id) if row.component_id else None
            ),
            self._references([row.id]).get(row.id, []),
        )

    def get(self, identity: str) -> Record:
        row = self.session.get(CheckpointBundleRow, identity)
        if row is None:
            raise DomainError("not_found", "Checkpoint bundle not found")
        return self._value(row)

    def add(self, value: Record, files: list[Record]) -> Record:
        row = CheckpointBundleRow(
            id=value["id"],
            name=value["name"],
            description=value.get("description", ""),
            component_id=value.get("component_id"),
            model_type=value.get("model_type"),
            model_params=value.get("model_params"),
            origin=value["origin"],
            source_experiment_id=value.get("source_experiment_id"),
            relative_key=value["relative_key"],
        )
        self.session.add(row)
        self.session.flush()
        for item in files:
            self.session.add(CheckpointBundleFileRow(bundle_id=row.id, **item))
        self.session.flush()
        return self._value(row)

    def replace_files(self, identity: str, files: list[Record], fields: Record) -> Record:
        row = self.session.get(CheckpointBundleRow, identity)
        if row is None:
            raise DomainError("not_found", "Checkpoint bundle not found")
        for key, value in fields.items():
            setattr(row, key, value)
        self.session.execute(
            delete(CheckpointBundleFileRow).where(CheckpointBundleFileRow.bundle_id == identity)
        )
        for item in files:
            self.session.add(CheckpointBundleFileRow(bundle_id=identity, **item))
        self.session.flush()
        return self._value(row)

    def update_metadata(self, identity: str, fields: Record) -> Record:
        row = self.session.get(CheckpointBundleRow, identity)
        if row is None:
            raise DomainError("not_found", "Checkpoint bundle not found")
        for key, value in fields.items():
            setattr(row, key, value)
        self.session.flush()
        return self._value(row)

    def delete(self, identity: str) -> Record:
        row = self.session.get(CheckpointBundleRow, identity)
        if row is None:
            raise DomainError("not_found", "Checkpoint bundle not found")
        value = self._value(row)
        self.session.execute(
            delete(CheckpointBundleFileRow).where(CheckpointBundleFileRow.bundle_id == identity)
        )
        self.session.execute(
            delete(ArtifactRow).where(ArtifactRow.relative_key.like(f"{row.relative_key}/%"))
        )
        self.session.execute(delete(CheckpointBundleRow).where(CheckpointBundleRow.id == identity))
        self.session.flush()
        return value

    def blocking_experiments(self, identity: str) -> list[Record]:
        latest = (
            select(
                ValidatedInputRow.experiment_id.label("experiment_id"),
                func.max(ValidatedInputRow.version).label("version"),
            )
            .group_by(ValidatedInputRow.experiment_id)
            .subquery()
        )
        rows = self.session.execute(
            select(ExperimentRow.id, ExperimentRow.name, ExperimentRow.state)
            .join(latest, latest.c.experiment_id == ExperimentRow.id)
            .join(
                ValidatedInputRow,
                (ValidatedInputRow.experiment_id == ExperimentRow.id)
                & (ValidatedInputRow.version == latest.c.version),
            )
            .where(
                ValidatedInputRow.checkpoint_bundle_id == identity,
                ExperimentRow.state.in_({"queued"} | ACTIVE_STATES),
            )
            .order_by(ExperimentRow.created_at)
        )
        return [{"id": item, "name": name, "state": state} for item, name, state in rows]

    def find_weights_duplicate(self, sha256: str, component_id: str) -> Record | None:
        """Return an existing bundle carrying the same weights for the same component."""
        row = self.session.scalar(
            select(CheckpointBundleRow)
            .join(
                CheckpointBundleFileRow,
                CheckpointBundleFileRow.bundle_id == CheckpointBundleRow.id,
            )
            .where(
                CheckpointBundleFileRow.role == "weights",
                CheckpointBundleFileRow.sha256 == sha256,
                CheckpointBundleRow.component_id == component_id,
            )
            .limit(1)
        )
        return self._value(row) if row is not None else None

    def for_experiment(self, identity: str) -> Record | None:
        row = self.session.scalar(
            select(CheckpointBundleRow)
            .where(
                CheckpointBundleRow.source_experiment_id == identity,
                CheckpointBundleRow.origin == "run",
            )
            .order_by(CheckpointBundleRow.created_at.desc())
            .limit(1)
        )
        return self._value(row) if row is not None else None

    def run_bundles(self, identity: str) -> list[Record]:
        """All run-produced bundles of one experiment, oldest first."""
        rows = self.session.scalars(
            select(CheckpointBundleRow)
            .where(
                CheckpointBundleRow.source_experiment_id == identity,
                CheckpointBundleRow.origin == "run",
            )
            .order_by(CheckpointBundleRow.created_at, CheckpointBundleRow.id)
        ).all()
        return [self._value(row) for row in rows]

    def bound_for_experiment(self, identity: str) -> Record | None:
        latest = self.session.scalar(
            select(ValidatedInputRow)
            .where(ValidatedInputRow.experiment_id == identity)
            .order_by(ValidatedInputRow.version.desc())
            .limit(1)
        )
        if latest is None or not latest.checkpoint_bundle_id:
            return None
        row = self.session.get(CheckpointBundleRow, latest.checkpoint_bundle_id)
        return self._value(row) if row is not None else None

    def component_for_model(self, model_type: str) -> Record | None:
        row = self.session.scalar(
            select(ComponentRow)
            .where(
                ComponentRow.scope == "model",
                func.lower(ComponentRow.type) == model_type.casefold(),
            )
            .order_by(ComponentRow.created_at.desc())
            .limit(1)
        )
        return _component_value(row)

    def list_bundles(self, filters: Record, page: int, page_size: int) -> Record:
        statement = select(CheckpointBundleRow)
        if filters.get("component_id"):
            statement = statement.where(CheckpointBundleRow.component_id == filters["component_id"])
        if filters.get("source_experiment_id"):
            statement = statement.where(
                CheckpointBundleRow.source_experiment_id == filters["source_experiment_id"]
            )
        if filters.get("q"):
            statement = statement.where(
                CheckpointBundleRow.name.contains(filters["q"], autoescape=True)
            )
        total = self.session.scalar(select(func.count()).select_from(statement.subquery())) or 0
        rows = self.session.scalars(
            statement.order_by(CheckpointBundleRow.created_at.desc(), CheckpointBundleRow.id.desc())
            .limit(page_size)
            .offset((page - 1) * page_size)
        ).all()
        references = self._references([row.id for row in rows])
        return {
            "items": [
                bundle_value(
                    row,
                    self._files(row.id),
                    _component_value(
                        self.session.get(ComponentRow, row.component_id)
                        if row.component_id
                        else None
                    ),
                    references.get(row.id, []),
                )
                for row in rows
            ],
            "total": total,
            "page": page,
            "page_size": page_size,
        }

    def touch_missing(self, identity: str) -> bool:
        """Guard used before deleting rows; returns whether any bundle exists."""
        return self.session.get(CheckpointBundleRow, identity) is not None

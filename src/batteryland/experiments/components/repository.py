"""Persist component lifecycle state and reference counts."""

from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from batteryland.common.time import utc_now
from batteryland.db.contracts import Record
from batteryland.db.models import ComponentStateRow, ExperimentRow, ValidatedInputRow
from batteryland.experiments.components.references import component_references


def state_value(row: ComponentStateRow) -> Record:
    return {
        "scope": row.scope,
        "type": row.type,
        "disabled": bool(row.disabled),
        "deleted": bool(row.deleted),
        "updated_at": row.updated_at,
    }


def state_name(value: Record | None) -> str:
    if value is None:
        return "enabled"
    if value["deleted"]:
        return "deleted"
    if value["disabled"]:
        return "disabled"
    return "enabled"


def _key(scope: str, name: str) -> tuple[str, str]:
    return scope.casefold(), name.casefold()


class SqlComponentRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    def states_for(self, keys: Iterable[tuple[str, str]]) -> dict[tuple[str, str], Record]:
        wanted = {_key(scope, name) for scope, name in keys}
        if not wanted:
            return {}
        rows = self.session.scalars(select(ComponentStateRow)).all()
        return {
            (row.scope, row.type): state_value(row)
            for row in rows
            if (row.scope, row.type) in wanted
        }

    def state(self, scope: str, name: str) -> Record | None:
        row = self.session.get(ComponentStateRow, _key(scope, name))
        return None if row is None else state_value(row)

    def set_state(self, scope: str, name: str, *, disabled: bool, deleted: bool) -> Record:
        key = _key(scope, name)
        row = self.session.get(ComponentStateRow, key)
        if row is None:
            row = ComponentStateRow(scope=key[0], type=key[1], disabled=disabled, deleted=deleted)
            self.session.add(row)
        else:
            row.disabled = disabled
            row.deleted = deleted
            row.updated_at = utc_now()
        self.session.flush()
        return state_value(row)

    def clear(self, keys: Iterable[tuple[str, str]]) -> None:
        for scope, name in {_key(scope, name) for scope, name in keys}:
            row = self.session.get(ComponentStateRow, (scope, name))
            if row is not None:
                self.session.delete(row)
        self.session.flush()

    def referenced_by(self) -> dict[tuple[str, str], int]:
        """Count saved experiment drafts whose configuration mentions each component."""
        rows = self.session.execute(
            select(ValidatedInputRow.experiment_id, ValidatedInputRow.config)
            .join(ExperimentRow, ExperimentRow.id == ValidatedInputRow.experiment_id)
            .where(ExperimentRow.state == "draft")
        ).all()
        seen: set[tuple[str, tuple[str, str]]] = set()
        counts: dict[tuple[str, str], int] = {}
        for experiment_id, config in rows:
            for reference in component_references(config):
                marker = (experiment_id, reference)
                if marker in seen:
                    continue
                seen.add(marker)
                counts[reference] = counts.get(reference, 0) + 1
        return counts

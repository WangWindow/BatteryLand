"""Dry-run proposals for moving and removing legacy storage leftovers.

The code builds typed proposals from the read-only report inputs and never
deletes, moves or creates anything.  The same proposals feed ``storage report``
so operators see one complete view, and ``storage migrate --dry-run`` can print
them alone before the maintainer decides what may be removed.
"""

from __future__ import annotations

import json
import sqlite3
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal

from batteryland.common.errors import DomainError
from batteryland.scheduler.states import EXPERIMENT_TERMINAL_STATES
from batteryland.storage.measure import age_days, is_empty_tree, measure
from batteryland.storage.roots import StorageRoots

ProposalKind = Literal[
    "empty_experiment_directory",
    "workspace_temp_leftover",
    "workspace_unreferenced",
    "legacy_receipts_directory",
]

PROPOSAL_LABELS: dict[str, str] = {
    "empty_experiment_directory": "结束实验的空目录",
    "workspace_temp_leftover": "工作区崩溃残留",
    "workspace_unreferenced": "未被引用的共享工作区",
    "legacy_receipts_directory": "旧版回执目录",
}

KIND_ORDER: tuple[str, ...] = (
    "empty_experiment_directory",
    "workspace_temp_leftover",
    "workspace_unreferenced",
    "legacy_receipts_directory",
)

# Crash leftovers from an interrupted workspace publish are proposed after
# this many days; younger ones may still be the publish another process owns.
WORKSPACE_TEMP_MIN_AGE_DAYS = 1.0


@dataclass(frozen=True)
class MigrationProposal:
    """One typed, read-only recommendation for operator-driven housekeeping."""

    kind: ProposalKind
    subject: str
    reason: str
    root: str | None = None
    size_bytes: int = 0
    file_count: int = 0
    data: dict[str, Any] = field(default_factory=dict)

    @property
    def label(self) -> str:
        return PROPOSAL_LABELS[self.kind]

    def to_dict(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "label": self.label,
            "subject": self.subject,
            "reason": self.reason,
            "root": self.root,
            "size_bytes": self.size_bytes,
            "file_count": self.file_count,
            "data": self.data,
        }


def build_proposals(
    roots: StorageRoots,
    connection: sqlite3.Connection | None,
    *,
    now: datetime | None = None,
) -> tuple[MigrationProposal, ...]:
    """Return every migration proposal without touching the filesystem or database.

    Args:
        roots: The managed layout for the data directory.
        connection: A query-only database connection, or ``None`` when the
            database is missing.  Without it, proposals that depend on rows
            (finished experiments and workspace references) are skipped.
        now: Comparison time, injectable for tests.
    """
    moment = now or datetime.now(UTC)
    proposals: list[MigrationProposal] = []
    if connection is not None:
        proposals.extend(_experiment_proposals(roots, connection))
        proposals.extend(_workspace_reference_proposals(roots, connection, moment))
    proposals.extend(_workspace_temp_proposals(roots, moment))
    proposals.extend(_legacy_receipt_proposals(roots))
    order = {kind: index for index, kind in enumerate(KIND_ORDER)}
    proposals.sort(key=lambda proposal: (order[proposal.kind], proposal.subject))
    return tuple(proposals)


def execution_workspace_references(connection: sqlite3.Connection) -> set[str]:
    """Return every workspace path stored in execution prepare or process records."""
    names: set[str] = set()
    rows = connection.execute("SELECT prepared, receipt FROM executions").fetchall()
    for prepared, receipt in rows:
        names.update(_workspace_values(prepared))
        names.update(_workspace_values(receipt))
    return names


def _workspace_values(value: Any) -> set[str]:
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except TypeError, ValueError:
            return set()
    else:
        parsed = value
    if not isinstance(parsed, dict):
        return set()
    workspace = parsed.get("workspace")
    return {str(workspace)} if isinstance(workspace, str) and workspace else set()


def _experiment_proposals(
    roots: StorageRoots, connection: sqlite3.Connection
) -> list[MigrationProposal]:
    proposals: list[MigrationProposal] = []
    rows = connection.execute("SELECT id, state FROM experiments ORDER BY id").fetchall()
    for identity, state in rows:
        if state not in EXPERIMENT_TERMINAL_STATES:
            continue
        try:
            directory = roots.experiment(str(identity))
        except DomainError, OSError:
            # An unsafe or missing experiment directory is already a report
            # finding; a migration proposal must not guess past it.
            continue
        if directory.is_symlink() or not directory.is_dir():
            continue
        for root_name, path in (
            ("experiment_workspace", roots.experiment_workspace(str(identity))),
            ("experiment_data_pool", roots.data_pool(str(identity))),
            ("experiment_pretrain", roots.pretrain(str(identity))),
        ):
            proposal = _empty_directory_proposal(
                roots, path, root_name, identity=str(identity), state=str(state)
            )
            if proposal is not None:
                proposals.append(proposal)
        runs = roots.runs(str(identity))
        if runs.is_symlink() or not runs.is_dir():
            continue
        try:
            entries = sorted(runs.iterdir())
        except OSError:
            continue
        for entry in entries:
            if entry.is_symlink() or not entry.is_dir():
                continue
            proposal = _empty_directory_proposal(
                roots, entry, "experiment_run", identity=str(identity), state=str(state)
            )
            if proposal is not None:
                proposals.append(proposal)
    return proposals


def _empty_directory_proposal(
    roots: StorageRoots,
    path: Path,
    root_name: str,
    *,
    identity: str,
    state: str,
) -> MigrationProposal | None:
    if path.is_symlink() or not path.is_dir() or not is_empty_tree(path):
        return None
    count, size = measure(path)
    return MigrationProposal(
        kind="empty_experiment_directory",
        subject=_relative(roots.data_dir, path),
        reason=(
            f"实验 {identity} 已结束（{state}），该目录没有任何文件或链接；"
            "删除目录不会影响执行回执。"
        ),
        root=root_name,
        size_bytes=size,
        file_count=count,
        data={"experiment_id": identity, "state": state},
    )


def _workspace_temp_proposals(roots: StorageRoots, moment: datetime) -> list[MigrationProposal]:
    root = roots.workspaces
    if root.is_symlink() or not root.is_dir():
        return []
    proposals: list[MigrationProposal] = []
    try:
        entries = sorted(root.iterdir())
    except OSError:
        return []
    for entry in entries:
        if not entry.name.startswith(".tmp-") or entry.is_symlink() or not entry.is_dir():
            continue
        age = age_days(entry, moment)
        if age <= WORKSPACE_TEMP_MIN_AGE_DAYS:
            continue
        count, size = measure(entry)
        proposals.append(
            MigrationProposal(
                kind="workspace_temp_leftover",
                subject=_relative(roots.data_dir, entry),
                reason=(
                    "共享工作区创建中断留下的临时目录，已超过一天；"
                    "它没有被发布，也没有执行会引用它。"
                ),
                root="workspaces",
                size_bytes=size,
                file_count=count,
                data={"age_days": round(age, 1)},
            )
        )
    return proposals


def _workspace_reference_proposals(
    roots: StorageRoots, connection: sqlite3.Connection, moment: datetime
) -> list[MigrationProposal]:
    root = roots.workspaces
    if root.is_symlink() or not root.is_dir():
        return []
    references = {_normalise(path) for path in execution_workspace_references(connection)}
    proposals: list[MigrationProposal] = []
    try:
        entries = sorted(root.iterdir())
    except OSError:
        return []
    for entry in entries:
        if entry.name.startswith(".") or entry.is_symlink() or not entry.is_dir():
            continue
        if _normalise(entry) in references:
            continue
        count, size = measure(entry)
        proposals.append(
            MigrationProposal(
                kind="workspace_unreferenced",
                subject=_relative(roots.data_dir, entry),
                reason=(
                    "没有任何执行的准备信息引用这个共享工作区；"
                    "旧回执可能没有记录指纹，删除前需人工确认。"
                ),
                root="workspaces",
                size_bytes=size,
                file_count=count,
                data={"age_days": round(age_days(entry, moment), 1)},
            )
        )
    return proposals


def _legacy_receipt_proposals(roots: StorageRoots) -> list[MigrationProposal]:
    path = roots.legacy_inputs
    if path.is_symlink() or not path.is_dir():
        return []
    count, size = measure(path)
    return [
        MigrationProposal(
            kind="legacy_receipts_directory",
            subject=_relative(roots.data_dir, path),
            reason=(
                "旧版执行回执目录（inputs/<实验 id>/）；当前代码不再写入，"
                "确认没有待对账回执后可以迁移或删除。"
            ),
            root=None,
            size_bytes=size,
            file_count=count,
        )
    ]


def _relative(data_dir: Path, path: Path) -> str:
    try:
        return path.relative_to(data_dir).as_posix()
    except ValueError:
        return path.as_posix()


def _normalise(path: str | Path) -> str:
    try:
        return str(Path(path).expanduser().resolve())
    except OSError:
        return str(path)

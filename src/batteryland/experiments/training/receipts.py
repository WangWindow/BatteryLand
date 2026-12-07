"""Database-first execution receipts with the file journal as recovery evidence."""

from __future__ import annotations

import logging
from dataclasses import dataclass

from batteryland.common.errors import DomainError
from batteryland.common.storage import experiment_directory
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.experiments.training.materializer import ExecutionMaterializer

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ReceiptReconciliation:
    """Executions whose missing database receipts startup filled from their files."""

    executions: tuple[str, ...] = ()
    prepare_receipts: int = 0
    process_receipts: int = 0
    skipped: tuple[str, ...] = ()

    @property
    def changed(self) -> bool:
        return bool(self.executions)

    def summary(self) -> str:
        """Describe the reconciliation for the startup facts block."""
        if not self.executions and not self.skipped:
            return "none"
        parts = []
        if self.executions:
            parts.append(
                f"{len(self.executions)} execution(s), "
                f"{self.prepare_receipts} prepare and {self.process_receipts} process receipt(s): "
                + ", ".join(self.executions)
            )
        if self.skipped:
            parts.append(
                f"{len(self.skipped)} inconsistent file receipt(s) left untouched: "
                + ", ".join(self.skipped)
            )
        return "; ".join(parts)


class ExecutionReceiptReconciler:
    """Fill missing ``executions`` receipts from verified file journal entries.

    The database row is the source of truth.  A crash between spawning a process
    and applying the scheduler's ``started`` event leaves the file journal ahead
    of the row, so startup copies those receipts across after applying the same
    manifest, identity, directory and configuration-hash checks as recovery.
    Files that fail those checks are reported and never written to the row.
    """

    def __init__(self, units: UnitOfWorkFactory, materializer: ExecutionMaterializer) -> None:
        self.units = units
        self.materializer = materializer

    def reconcile(self) -> ReceiptReconciliation:
        changed: list[str] = []
        skipped: list[str] = []
        prepare_count = 0
        process_count = 0
        with self.units() as unit:
            for candidate in unit.experiments.receipts_to_reconcile():
                identity = str(candidate["experiment_id"])
                try:
                    inputs = (
                        experiment_directory(self.materializer.experiments_root, identity)
                        / "inputs"
                    )
                except DomainError as exc:
                    logger.warning(
                        "Execution receipt reconciliation skipped %s: %s", identity, exc.message
                    )
                    skipped.append(identity)
                    continue
                if not any(
                    (inputs / f"{stage}-receipt.json").is_file() for stage in ("prepare", "process")
                ):
                    # Nothing was journalled (for example a queued execution or a
                    # historical row whose files were pruned); the row stays as is.
                    continue
                try:
                    recovered = self.materializer.recover_receipts(
                        identity, str(candidate["intent_id"])
                    )
                except DomainError as exc:
                    logger.warning(
                        "Execution receipt reconciliation skipped %s: %s", identity, exc.message
                    )
                    skipped.append(identity)
                    continue
                fields: Record = {}
                if (
                    "prepared" in recovered
                    and unit.experiments.stored_receipt(identity, "prepare") is None
                ):
                    fields["prepare_receipt"] = recovered["prepared"]
                    prepare_count += 1
                if (
                    "receipt" in recovered
                    and unit.experiments.stored_receipt(identity, "process") is None
                ):
                    fields["receipt"] = recovered["receipt"]
                    process_count += 1
                if not fields:
                    continue
                unit.experiments.update_execution(identity, fields)
                changed.append(identity)
            if changed:
                logger.info(
                    "Reconciled %d execution receipt row(s) from the file journal: %s",
                    len(changed),
                    ", ".join(changed),
                )
        return ReceiptReconciliation(
            executions=tuple(changed),
            prepare_receipts=prepare_count,
            process_receipts=process_count,
            skipped=tuple(skipped),
        )

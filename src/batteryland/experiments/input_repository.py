"""Persistence for provider-validated original experiment input."""

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from batteryland.common.errors import DomainError
from batteryland.db.contracts import Record
from batteryland.db.models import ValidatedInputRow, ValidatedSplitMemberRow


class SqlValidatedInputRepository:
    def __init__(self, session: Session) -> None:
        self.session = session

    @staticmethod
    def _partitions(split: Record) -> dict[str, list[str]]:
        """Return train/val/test names for an ordinary or federated payload."""
        clients = split.get("clients")
        if isinstance(clients, list):
            return {
                "train": [
                    file_name
                    for client in clients
                    if isinstance(client, dict)
                    for file_name in client.get("files", [])
                ],
                "val": list(split.get("val", [])),
                "test": list(split.get("test", [])),
            }
        return {partition: list(split[partition]) for partition in ("train", "val", "test")}

    def add(self, experiment_id: str, version: int, value: Record) -> None:
        split = value["split"]
        partitions = self._partitions(split)
        counts = {partition: len(partitions[partition]) for partition in ("train", "val", "test")}
        self.session.add(
            ValidatedInputRow(
                experiment_id=experiment_id,
                version=version,
                split_counts=counts,
                **value,
            )
        )
        for partition, members in partitions.items():
            for ordinal, file_name in enumerate(members):
                self.session.add(
                    ValidatedSplitMemberRow(
                        experiment_id=experiment_id,
                        version=version,
                        partition=partition,
                        ordinal=ordinal,
                        file_name=file_name,
                    )
                )
        self.session.flush()

    def provider_commits(self) -> set[str]:
        """Distinct, non-blank provider revisions referenced by validated inputs."""
        values = self.session.scalars(select(ValidatedInputRow.provider_commit).distinct())
        return {value.strip() for value in values if isinstance(value, str) and value.strip()}

    def get(self, experiment_id: str, version: int | None = None) -> Record:
        row = (
            self.session.get(ValidatedInputRow, (experiment_id, version))
            if version is not None
            else self.session.scalar(
                select(ValidatedInputRow)
                .where(ValidatedInputRow.experiment_id == experiment_id)
                .order_by(ValidatedInputRow.version.desc())
                .limit(1)
            )
        )
        if row is None:
            raise DomainError("not_found", "Validated experiment input not found")
        return (
            {
                key: getattr(row, key)
                for key in (
                    "experiment_id",
                    "version",
                    "config_text",
                    "split_text",
                    "config_sha256",
                    "split_sha256",
                    "split_id",
                    "split_version",
                    "federated_split_id",
                    "config",
                    "split",
                    "receipt",
                    "provider_commit",
                    "created_at",
                )
            }
            | {
                "checkpoint_id": row.checkpoint_bundle_id,
            }
            | {
                "split_counts": row.split_counts
                or {
                    partition: len(self._partitions(row.split)[partition])
                    for partition in ("train", "val", "test")
                }
            }
        )

    def members(
        self,
        experiment_id: str,
        version: int | None,
        partition: str | None,
        page: int,
        page_size: int,
    ) -> Record:
        head = self.get(experiment_id, version)
        query = select(ValidatedSplitMemberRow).where(
            ValidatedSplitMemberRow.experiment_id == experiment_id,
            ValidatedSplitMemberRow.version == head["version"],
        )
        if partition is not None:
            query = query.where(ValidatedSplitMemberRow.partition == partition)
        total = self.session.scalar(select(func.count()).select_from(query.subquery())) or 0
        rows = self.session.scalars(
            query.order_by(ValidatedSplitMemberRow.partition, ValidatedSplitMemberRow.ordinal)
            .limit(page_size)
            .offset((page - 1) * page_size)
        ).all()
        return {
            "items": [
                {"partition": row.partition, "ordinal": row.ordinal, "file_name": row.file_name}
                for row in rows
            ],
            "total": total,
            "page": page,
            "page_size": page_size,
        }

"""Transactional ownership and execution state for the in-process scheduler."""

from collections.abc import Sequence

from batteryland.db.contracts import Record, UnitOfWorkFactory


class SchedulerStateService:
    def __init__(self, units: UnitOfWorkFactory) -> None:
        self.units = units

    def heartbeat(self, node_id: str, resources: Record) -> Record:
        with self.units() as unit:
            return unit.workers.heartbeat(node_id, resources)

    def nodes(self) -> list[Record]:
        with self.units() as unit:
            return unit.workers.nodes()

    def occupancy(self) -> dict[str, int]:
        with self.units() as unit:
            return unit.workers.occupancy()

    def claim(
        self,
        identity: str,
        revision: int,
        node_id: str,
        device: str,
        request_id: str,
        max_jobs_per_gpu: int,
        min_free_bytes: int,
    ) -> tuple[Record, bool]:
        with self.units() as unit:
            return unit.workers.claim(
                identity,
                revision,
                node_id,
                device,
                request_id,
                max_jobs_per_gpu,
                min_free_bytes,
            )

    def active(self, node_id: str) -> list[Record]:
        with self.units() as unit:
            return unit.workers.active(node_id)

    def ensure_owner(self, identity: str, token: str) -> None:
        with self.units() as unit:
            unit.workers.ensure_owner(identity, token)

    def event(
        self, identity: str, event_id: str, token: str, revision: int, kind: str, data: Record
    ) -> Record:
        with self.units() as unit:
            return unit.workers.event(identity, event_id, token, revision, kind, data)

    # Persisted background jobs ------------------------------------------------

    def start_analysis_index(
        self, source_ids: Sequence[str] | None, force: bool = False
    ) -> tuple[Record, bool]:
        with self.units() as unit:
            return unit.workers.start_analysis_index(
                list(source_ids) if source_ids is not None else None, force
            )

    def jobs(self) -> list[Record]:
        with self.units() as unit:
            return unit.workers.jobs()

    def job(self, identity: str) -> Record:
        with self.units() as unit:
            return unit.workers.job(identity)

    def live_analysis_index(self) -> Record | None:
        with self.units() as unit:
            return unit.workers.live_analysis_index()

    def update_job(self, identity: str, state: str, fields: Record) -> Record:
        with self.units() as unit:
            return unit.workers.update_job(identity, state, fields)

    def sweep_jobs(self) -> list[Record]:
        with self.units() as unit:
            unit.analysis.requeue_running()
            return unit.workers.sweep_jobs()

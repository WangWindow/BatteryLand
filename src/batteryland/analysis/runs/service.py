"""Record battery index and domain-shift analyses.

The index job remains the execution source of truth while it is live, so the
recording service stores the queued row keyed by the scheduler job and the
scheduler owns the later state changes. Domain-shift analyses are synchronous,
so their complete result is stored immediately. Every domain-shift run records
its operation-log entry in the same unit of work.
"""

from __future__ import annotations

from typing import Any

from batteryland.audit.record import OperationLogEntry, record_operation
from batteryland.common.errors import DomainError
from batteryland.common.time import utc_now
from batteryland.db.contracts import Record, UnitOfWorkFactory
from batteryland.scheduler.states import (
    ANALYSIS_INDEX_REBUILD_TITLE,
    ANALYSIS_INDEX_TITLE,
    ANALYSIS_INDEX_UNIT,
)

BATTERY_INDEX = "battery_index"
DOMAIN_SHIFT = "domain_shift"


def _index_title(force: bool) -> str:
    return ANALYSIS_INDEX_REBUILD_TITLE if force else ANALYSIS_INDEX_TITLE


def _domain_summary(result: Record) -> str | None:
    summary = result.get("summary")
    if not isinstance(summary, dict):
        return None
    sources = summary.get("source_count")
    targets = summary.get("target_count")
    features = summary.get("feature_count")
    samples = summary.get("sample_count")
    unit = summary.get("sample_unit")
    if None in (sources, targets, features, samples):
        return None
    sample_text = f"{samples} 个{unit}" if unit else f"{samples} 个样本"
    return f"源域 {sources} 个数据集，目标域 {targets} 个数据集，{features} 个特征，{sample_text}"


class AnalysisRunService:
    def __init__(self, units: UnitOfWorkFactory, scheduler: Any, domain_shift: Any) -> None:
        self.units = units
        self.scheduler = scheduler
        self.domain_shift = domain_shift

    # Index recording ---------------------------------------------------------

    def record_battery_index(
        self,
        job_id: str,
        *,
        force: bool,
        source_ids: list[str] | None,
    ) -> Record:
        title = _index_title(force)
        params = {
            "source_ids": list(source_ids) if source_ids is not None else None,
            "force": bool(force),
        }
        with self.units() as unit:
            existing = unit.analysis_runs.find_for_job(job_id)
            if existing is not None:
                return existing
            return unit.analysis_runs.create(
                kind=BATTERY_INDEX,
                title=title,
                state="queued",
                params=params,
                progress_unit=ANALYSIS_INDEX_UNIT,
                scheduler_job_id=job_id,
            )

    # Domain-shift recording --------------------------------------------------

    def run_domain_shift(self, request: Record) -> Record:
        title = self._domain_title(request)
        started_at = utc_now()
        try:
            result = self.domain_shift.analyze(request)
        except Exception as exc:
            error = str(exc) or type(exc).__name__
            with self.units() as unit:
                unit.analysis_runs.create(
                    kind=DOMAIN_SHIFT,
                    title=title,
                    state="failed",
                    params=request,
                    summary="域差异分析失败",
                    error=error,
                    started_at=started_at,
                    finished_at=started_at,
                )
            raise
        summary = _domain_summary(result)
        with self.units() as unit:
            run = unit.analysis_runs.create(
                kind=DOMAIN_SHIFT,
                title=title,
                state="succeeded",
                params=request,
                result=result,
                summary=summary,
                started_at=started_at,
                finished_at=started_at,
            )
            counts = result.get("summary") if isinstance(result.get("summary"), dict) else {}
            record_operation(
                unit,
                OperationLogEntry(
                    category="analysis",
                    action="运行域差异分析",
                    target_kind="analysis_run",
                    target_id=run["id"],
                    target_name=title,
                    summary=f"运行域差异分析：{title}",
                    detail={
                        "source_count": counts.get("source_count"),
                        "target_count": counts.get("target_count"),
                        "feature_count": counts.get("feature_count"),
                        "sample_count": counts.get("sample_count"),
                    },
                ),
            )
        result["analysis_run_id"] = run["id"]
        return result

    def _domain_title(self, request: Record) -> str:
        sources = [str(item) for item in request.get("source_ids") or []]
        targets = [str(item) for item in request.get("target_ids") or []]
        source_names = self._dataset_names(sources)
        target_names = self._dataset_names(targets)
        if not source_names or not target_names:
            return DOMAIN_SHIFT
        return f"{'、'.join(source_names)} → {'、'.join(target_names)}"

    def _dataset_names(self, identities: list[str]) -> list[str]:
        if not identities:
            return []
        names = []
        with self.units() as unit:
            for identity in identities:
                try:
                    names.append(str(unit.resources.get_source(identity)["name"]))
                except DomainError:
                    names.append(identity[:8])
        return names

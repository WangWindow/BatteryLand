"""Record and replay battery index and domain-shift analyses.

The index job remains the execution source of truth while it is live: list and
detail reads derive state and progress from the linked scheduler job, then
persist the final result once the job terminates. Domain-shift analyses are
synchronous, so their complete result is stored immediately. Every mutation
records its operation-log entry in the same unit of work.
"""

from __future__ import annotations

from typing import Any

from batteryland.audit.record import OperationLogEntry, record_operation
from batteryland.common.errors import DomainError
from batteryland.common.time import utc_now
from batteryland.db.contracts import Record, UnitOfWork, UnitOfWorkFactory
from batteryland.scheduler.states import (
    ANALYSIS_INDEX_REBUILD_TITLE,
    ANALYSIS_INDEX_TITLE,
    ANALYSIS_INDEX_UNIT,
    JOB_STATE_TO_RUN_STATE,
    RUN_STATE_LABELS,
    TERMINAL_JOB_STATES,
)

BATTERY_INDEX = "battery_index"
DOMAIN_SHIFT = "domain_shift"

RUN_KINDS: dict[str, str] = {
    BATTERY_INDEX: "分析索引",
    DOMAIN_SHIFT: "域差异分析",
}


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


def _coverage(sources: list[Record]) -> Record:
    return {
        "analyzed": sum(int(item["analyzed"]) for item in sources),
        "failed": sum(int(item["failed"]) for item in sources),
        "pending": sum(int(item["pending"]) for item in sources),
        "total": sum(int(item["total"]) for item in sources),
    }


class AnalysisRunService:
    def __init__(self, units: UnitOfWorkFactory, scheduler: Any, domain_shift: Any) -> None:
        self.units = units
        self.scheduler = scheduler
        self.domain_shift = domain_shift

    # Reads -------------------------------------------------------------------

    @staticmethod
    def meta() -> Record:
        return {
            "kinds": [{"value": value, "label": label} for value, label in RUN_KINDS.items()],
            "states": [
                {"value": value, "label": label} for value, label in RUN_STATE_LABELS.items()
            ],
        }

    def list_runs(
        self,
        *,
        q: str | None,
        kind: str | None,
        state: str | None,
        page: int,
        page_size: int,
    ) -> Record:
        with self.units() as unit:
            result = unit.analysis_runs.list(
                q=q, kind=kind, state=state, page=page, page_size=page_size
            )
            job_ids = [
                item["scheduler_job_id"]
                for item in result["items"]
                if item["kind"] == BATTERY_INDEX
                and item["state"] not in TERMINAL_JOB_STATES
                and item["scheduler_job_id"]
            ]
            jobs = unit.analysis_runs.jobs(job_ids)
            result["items"] = [
                self._mirror(
                    unit,
                    item,
                    job=jobs.get(item["scheduler_job_id"]),
                    jobs_loaded=True,
                )
                for item in result["items"]
            ]
            return result

    def detail(self, identity: str) -> Record:
        with self.units() as unit:
            run = unit.analysis_runs.get(identity, include_archived=False, include_result=True)
            if run is None:
                raise DomainError("not_found", "分析记录不存在")
            return self._mirror(unit, run)

    def find(self, identity: str) -> Record:
        with self.units() as unit:
            run = unit.analysis_runs.get(identity)
            if run is None:
                raise DomainError("not_found", "分析记录不存在")
            return self._mirror(unit, run)

    # Index recording and mirroring ------------------------------------------

    def record_battery_index(
        self,
        job_id: str,
        *,
        force: bool,
        source_ids: list[str] | None,
        rerun_of: str | None = None,
    ) -> Record:
        title = _index_title(force)
        params = {
            "source_ids": list(source_ids) if source_ids is not None else None,
            "force": bool(force),
        }
        with self.units() as unit:
            if rerun_of is None:
                existing = unit.analysis_runs.find_for_job(job_id)
                if existing is not None:
                    return existing
            run = unit.analysis_runs.create(
                kind=BATTERY_INDEX,
                title=title,
                state="queued",
                params=params,
                progress_unit=ANALYSIS_INDEX_UNIT,
                scheduler_job_id=job_id,
            )
            if rerun_of is not None:
                self._log_rerun(unit, run, rerun_of)
            return run

    def _mirror(
        self,
        unit: UnitOfWork,
        run: Record,
        *,
        job: Record | None = None,
        jobs_loaded: bool = False,
    ) -> Record:
        if (
            run["kind"] != BATTERY_INDEX
            or run["state"] in TERMINAL_JOB_STATES
            or not run["scheduler_job_id"]
        ):
            return run
        if not jobs_loaded:
            job = unit.analysis_runs.job(run["scheduler_job_id"])
        if job is None:
            return run

        state = JOB_STATE_TO_RUN_STATE.get(str(job["state"]), str(run["state"]))
        progress = job.get("progress") or {}
        done = int(progress.get("job_done") or 0)
        total = int(progress.get("job_total") or 0)
        if total == 0:
            done = int(progress.get("analyzed") or 0)
            total = int(progress.get("total") or 0)
        updates: Record = {}
        if state != run["state"]:
            updates["state"] = state
        if done != run["progress_done"]:
            updates["progress_done"] = done
        if total != run["progress_total"]:
            updates["progress_total"] = total
        if job["started_at"] and not run["started_at"]:
            updates["started_at"] = job["started_at"]

        if state in TERMINAL_JOB_STATES:
            sources = unit.analysis.coverage_by_source((run["params"] or {}).get("source_ids"))
            coverage = _coverage(sources)
            error = job.get("error")
            summary = self._index_summary(state, coverage, error)
            updates.update(
                {
                    "state": state,
                    "progress_done": done,
                    "progress_total": total,
                    "finished_at": job["finished_at"] or utc_now(),
                    "error": error,
                    "summary": summary,
                    "result": {
                        "coverage": coverage,
                        "sources": sources,
                        "job": {
                            "total": int(progress.get("job_total") or 0),
                            "done": int(progress.get("job_done") or 0),
                        },
                    },
                }
            )
        elif state == "paused" and job.get("error"):
            updates["error"] = job["error"]

        if updates:
            stored = unit.analysis_runs.save(run["id"], updates)
            if state in TERMINAL_JOB_STATES:
                if "result" in run:
                    stored["result"] = updates.get("result", run.get("result"))
                return stored
            stored = stored | {"summary": self._index_live_summary(done, total)}
            if "result" in run:
                stored["result"] = run.get("result")
            return stored
        return run | {"summary": self._index_live_summary(done, total)}

    @staticmethod
    def _index_live_summary(done: int, total: int) -> str | None:
        if total <= 0:
            return None
        return f"已分析 {done} / {total} 块电池"

    @staticmethod
    def _index_summary(state: str, coverage: Record, error: str | None) -> str:
        if state == "succeeded":
            return f"分析索引完成：已分析 {coverage['analyzed']} / {coverage['total']} 块电池"
        if state == "cancelled":
            return "分析索引已取消"
        message = (error or "未知错误").strip()
        return f"分析索引失败：{message}"

    # Domain-shift recording --------------------------------------------------

    def run_domain_shift(self, request: Record) -> Record:
        run, result = self._domain_shift_run(request, rerun_of=None, raise_errors=True)
        assert result is not None
        result["analysis_run_id"] = run["id"]
        return result

    def _domain_shift_run(
        self, request: Record, *, rerun_of: str | None, raise_errors: bool
    ) -> tuple[Record, Record | None]:
        title = self._domain_title(request)
        started_at = utc_now()
        try:
            result = self.domain_shift.analyze(request)
        except Exception as exc:
            error = str(exc) or type(exc).__name__
            with self.units() as unit:
                run = unit.analysis_runs.create(
                    kind=DOMAIN_SHIFT,
                    title=title,
                    state="failed",
                    params=request,
                    summary="域差异分析失败",
                    error=error,
                    started_at=started_at,
                    finished_at=started_at,
                )
                if rerun_of is not None:
                    self._log_rerun(unit, run, rerun_of)
            if raise_errors:
                raise
            return run, None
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
            if rerun_of is not None:
                self._log_rerun(unit, run, rerun_of)
            else:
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
        return run, result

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

    def _log_rerun(self, unit: UnitOfWork, run: Record, source_run_id: str) -> None:
        record_operation(
            unit,
            OperationLogEntry(
                category="analysis",
                action="重新运行分析",
                target_kind="analysis_run",
                target_id=run["id"],
                target_name=run["title"],
                summary=f"重新运行分析：{run['title']}",
                detail={"source_run_id": source_run_id, "kind": run["kind"]},
            ),
        )

    # Rerun and archive -------------------------------------------------------

    def rerun(self, identity: str) -> Record:
        original = self.find(identity)
        if original["kind"] == BATTERY_INDEX:
            return self._rerun_battery_index(original)
        if original["kind"] == DOMAIN_SHIFT:
            run, _ = self._domain_shift_run(
                original["params"], rerun_of=identity, raise_errors=False
            )
            return self.detail(run["id"])
        raise DomainError("invalid_input", "未知的分析类型")

    def _rerun_battery_index(self, original: Record) -> Record:
        params = original["params"] or {}
        force = bool(params.get("force"))
        source_ids = params.get("source_ids")
        try:
            job = self.scheduler.submit(
                "analysis_index",
                {"source_ids": source_ids, "force": force},
                requested_device="cpu",
                min_free_bytes=0,
            )
        except Exception as exc:
            error = str(exc) or type(exc).__name__
            with self.units() as unit:
                run = unit.analysis_runs.create(
                    kind=BATTERY_INDEX,
                    title=_index_title(force),
                    state="failed",
                    params=params,
                    progress_unit=ANALYSIS_INDEX_UNIT,
                    summary="分析索引启动失败",
                    error=error,
                    started_at=utc_now(),
                    finished_at=utc_now(),
                )
                self._log_rerun(unit, run, original["id"])
            return self.detail(run["id"])
        run = self.record_battery_index(
            job.id, force=force, source_ids=source_ids, rerun_of=original["id"]
        )
        return self.detail(run["id"])

    def archive(self, identity: str) -> Record:
        with self.units() as unit:
            run = unit.analysis_runs.get(identity)
            if run is None:
                raise DomainError("not_found", "分析记录不存在")
            archived = unit.analysis_runs.archive(identity, utc_now())
            assert archived is not None
            record_operation(
                unit,
                OperationLogEntry(
                    category="analysis",
                    action="删除分析记录",
                    target_kind="analysis_run",
                    target_id=archived["id"],
                    target_name=archived["title"],
                    summary=f"删除分析记录：{archived['title']}",
                    detail={"kind": archived["kind"], "state": archived["state"]},
                ),
            )
            return {"id": archived["id"], "archived_at": archived["archived_at"]}

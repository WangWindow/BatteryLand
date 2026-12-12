"""The one vocabulary for job, experiment and analysis-run states.

The names, sets and labels here are the API and UI contract.  Values are
deliberately plain strings because they are stored in SQLite and sent over
HTTP; the sets only group them.  Application modules import this module
directly; it is the scheduler's third public seam next to ``contract`` and
``core``.
"""

from __future__ import annotations

from typing import Literal

TRAIN_KIND = "train"
ANALYSIS_INDEX_KIND = "analysis_index"

QUEUED_STATE = "queued"
STARTING_STATE = "starting"
RUNNING_STATE = "running"
PAUSING_STATE = "pausing"
PAUSED_STATE = "paused"
STOPPING_STATE = "stopping"
STOPPED_STATE = "stopped"
NEEDS_RECONCILIATION_STATE = "needs_reconciliation"
SUCCEEDED_STATE = "succeeded"
FAILED_STATE = "failed"
CANCELLED_STATE = "cancelled"

# A live job still owns its row and may report progress.
LIVE_JOB_STATES = frozenset(
    {QUEUED_STATE, STARTING_STATE, RUNNING_STATE, PAUSING_STATE, PAUSED_STATE}
)
# A job with an executor lease or a slot reservation.
ACTIVE_JOB_STATES = frozenset({STARTING_STATE, RUNNING_STATE, PAUSING_STATE})
TERMINAL_JOB_STATES = frozenset({SUCCEEDED_STATE, FAILED_STATE, CANCELLED_STATE})
JOB_STATES = LIVE_JOB_STATES | TERMINAL_JOB_STATES

# The HTTP job view: analysis jobs add pausing/paused, while training jobs are
# stored with the experiment vocabulary (including stopping/needs_reconciliation).
JobState = Literal[
    "queued",
    "starting",
    "running",
    "stopping",
    "pausing",
    "paused",
    "needs_reconciliation",
    "succeeded",
    "failed",
    "cancelled",
    "stopped",
]

# The core's queue summary lists jobs that hold a lease.
ACTIVE_QUEUE_STATES = frozenset(
    {STARTING_STATE, RUNNING_STATE, STOPPING_STATE, NEEDS_RECONCILIATION_STATE}
)
# The jobs endpoint sorts these after waiting jobs; it also includes pausing.
ACTIVE_JOB_VIEW_STATES = ACTIVE_QUEUE_STATES | frozenset({PAUSING_STATE})

# Experiment lifecycle: stopping and reconciliation still count as active,
# stopped is a terminal experiment state that has no scheduler equivalent.
EXPERIMENT_ACTIVE_STATES = frozenset(
    {STARTING_STATE, RUNNING_STATE, STOPPING_STATE, NEEDS_RECONCILIATION_STATE}
)
EXPERIMENT_TERMINAL_STATES = TERMINAL_JOB_STATES | frozenset({STOPPED_STATE})
EXPERIMENT_STATES = (
    EXPERIMENT_ACTIVE_STATES | EXPERIMENT_TERMINAL_STATES | frozenset({QUEUED_STATE})
)

# Clearing a queue row is only ever an allow-list of terminal states.
CLEAR_FINISHED_STATES = frozenset({SUCCEEDED_STATE})
CLEAR_ABNORMAL_STATES = frozenset(
    {FAILED_STATE, NEEDS_RECONCILIATION_STATE, STOPPED_STATE, CANCELLED_STATE}
)
CLEAR_CATEGORIES: dict[str, frozenset[str]] = {
    "finished": CLEAR_FINISHED_STATES,
    "abnormal": CLEAR_ABNORMAL_STATES,
}

# Labels exposed by GET /api/v1/analysis-runs/meta; order is the UI order.
RUN_STATE_LABELS: dict[str, str] = {
    QUEUED_STATE: "排队中",
    RUNNING_STATE: "运行中",
    PAUSED_STATE: "已暂停",
    SUCCEEDED_STATE: "已完成",
    FAILED_STATE: "失败",
    CANCELLED_STATE: "已取消",
}

# How an analysis run mirrors its linked scheduler job.
JOB_STATE_TO_RUN_STATE: dict[str, str] = {
    QUEUED_STATE: QUEUED_STATE,
    STARTING_STATE: RUNNING_STATE,
    RUNNING_STATE: RUNNING_STATE,
    PAUSING_STATE: PAUSED_STATE,
    PAUSED_STATE: PAUSED_STATE,
    SUCCEEDED_STATE: SUCCEEDED_STATE,
    FAILED_STATE: FAILED_STATE,
    CANCELLED_STATE: CANCELLED_STATE,
}

# Analysis-index labels.  The run title and the scheduler job name differ on
# purpose: a run is "分析索引", the job that builds it is "建立分析索引".
ANALYSIS_INDEX_TITLE = "分析索引"
ANALYSIS_INDEX_REBUILD_TITLE = "重建分析索引"
ANALYSIS_INDEX_JOB_NAME = "建立分析索引"
ANALYSIS_INDEX_REBUILD_JOB_NAME = "重建分析索引"
ANALYSIS_INDEX_UNIT = "块电池"

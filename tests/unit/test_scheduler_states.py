"""The shared state module carries exactly the values and labels the maps had."""

from batteryland.experiments.records.states import ACTIVE_STATES, TERMINAL_STATES
from batteryland.experiments.training.training_store import TRAIN_JOB_STATES
from batteryland.scheduler import states


def test_job_state_sets_match_the_previous_maps() -> None:
    assert states.LIVE_JOB_STATES == {"queued", "starting", "running", "pausing", "paused"}
    assert states.ACTIVE_JOB_STATES == {"starting", "running", "pausing"}
    assert states.TERMINAL_JOB_STATES == {"succeeded", "failed", "cancelled"}
    assert states.JOB_STATES == states.LIVE_JOB_STATES | states.TERMINAL_JOB_STATES

    assert states.ACTIVE_QUEUE_STATES == {
        "starting",
        "running",
        "stopping",
        "needs_reconciliation",
    }
    assert states.ACTIVE_JOB_VIEW_STATES == {
        "starting",
        "running",
        "pausing",
        "stopping",
        "needs_reconciliation",
    }


def test_clear_categories_match_the_previous_maps() -> None:
    assert states.CLEAR_FINISHED_STATES == {"succeeded"}
    assert states.CLEAR_ABNORMAL_STATES == {
        "failed",
        "needs_reconciliation",
        "stopped",
        "cancelled",
    }
    assert states.CLEAR_CATEGORIES == {
        "finished": states.CLEAR_FINISHED_STATES,
        "abnormal": states.CLEAR_ABNORMAL_STATES,
    }


def test_experiment_sets_match_the_previous_maps() -> None:
    assert states.EXPERIMENT_ACTIVE_STATES == {
        "starting",
        "running",
        "stopping",
        "needs_reconciliation",
    }
    assert states.EXPERIMENT_TERMINAL_STATES == {"succeeded", "failed", "cancelled", "stopped"}
    assert states.EXPERIMENT_STATES == {
        "queued",
        "starting",
        "running",
        "stopping",
        "needs_reconciliation",
        "succeeded",
        "failed",
        "stopped",
        "cancelled",
    }
    assert ACTIVE_STATES == states.EXPERIMENT_ACTIVE_STATES
    assert TERMINAL_STATES == states.EXPERIMENT_TERMINAL_STATES


def test_run_state_labels_and_mapping_match_the_previous_maps() -> None:
    assert list(states.RUN_STATE_LABELS.items()) == [
        ("queued", "排队中"),
        ("running", "运行中"),
        ("paused", "已暂停"),
        ("succeeded", "已完成"),
        ("failed", "失败"),
        ("cancelled", "已取消"),
    ]
    assert states.JOB_STATE_TO_RUN_STATE == {
        "queued": "queued",
        "starting": "running",
        "running": "running",
        "pausing": "paused",
        "paused": "paused",
        "succeeded": "succeeded",
        "failed": "failed",
        "cancelled": "cancelled",
    }


def test_analysis_index_labels_match_the_previous_constants() -> None:
    assert states.ANALYSIS_INDEX_TITLE == "分析索引"
    assert states.ANALYSIS_INDEX_REBUILD_TITLE == "重建分析索引"
    assert states.ANALYSIS_INDEX_JOB_NAME == "建立分析索引"
    assert states.ANALYSIS_INDEX_REBUILD_JOB_NAME == "重建分析索引"
    assert states.ANALYSIS_INDEX_UNIT == "块电池"


def test_derived_maps_are_aliases_not_copies() -> None:
    assert TRAIN_JOB_STATES is states.EXPERIMENT_STATES

"""States shared by the persisted scheduler jobs and their callers."""

LIVE_JOB_STATES = frozenset({"queued", "starting", "running", "pausing", "paused"})
ACTIVE_JOB_STATES = frozenset({"starting", "running", "pausing"})
TERMINAL_JOB_STATES = frozenset({"succeeded", "failed", "cancelled"})

JOB_STATES = LIVE_JOB_STATES | TERMINAL_JOB_STATES

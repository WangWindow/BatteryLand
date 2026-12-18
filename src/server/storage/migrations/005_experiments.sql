-- A draft moves forward. A submitted run retains its exact snapshot and partition.
CREATE TABLE experiments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    revision INTEGER NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
    updated_at INTEGER NOT NULL,
    split_id TEXT NOT NULL REFERENCES split_versions(id),
    yaml TEXT NOT NULL,
    model TEXT NOT NULL
) STRICT;

CREATE TABLE runs (
    number INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    experiment_id TEXT NOT NULL REFERENCES experiments(id),
    name TEXT NOT NULL,
    revision INTEGER NOT NULL,
    submit_key TEXT NOT NULL UNIQUE,
    split_id TEXT NOT NULL REFERENCES split_versions(id),
    yaml TEXT NOT NULL,
    config TEXT NOT NULL CHECK (json_valid(config)),
    environment TEXT NOT NULL CHECK (json_valid(environment)),
    test_key TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    state TEXT NOT NULL CHECK (state IN (
        'queued', 'preparing', 'training', 'evaluating', 'stopping',
        'succeeded', 'failed', 'cancelled', 'interrupted'
    )),
    message TEXT NOT NULL,
    prepared INTEGER NOT NULL DEFAULT 0,
    reused INTEGER NOT NULL DEFAULT 0,
    epoch INTEGER NOT NULL DEFAULT 0,
    best_epoch INTEGER,
    validation REAL,
    parameters INTEGER,
    label_mean REAL,
    label_scale REAL,
    metrics TEXT CHECK (metrics IS NULL OR json_valid(metrics)),
    artifacts TEXT CHECK (artifacts IS NULL OR json_valid(artifacts)),
    estimates TEXT CHECK (estimates IS NULL OR json_valid(estimates))
) STRICT;

CREATE INDEX runs_by_experiment ON runs(experiment_id, number);
CREATE INDEX runs_by_state ON runs(state, number);

CREATE TABLE run_events (
    run_id TEXT NOT NULL REFERENCES runs(id),
    at INTEGER NOT NULL,
    state TEXT NOT NULL,
    message TEXT NOT NULL
) STRICT;

CREATE INDEX events_by_run ON run_events(run_id);

CREATE TABLE epochs (
    run_id TEXT NOT NULL REFERENCES runs(id),
    epoch INTEGER NOT NULL,
    loss REAL NOT NULL,
    training REAL NOT NULL,
    validation REAL NOT NULL,
    PRIMARY KEY (run_id, epoch)
) STRICT;

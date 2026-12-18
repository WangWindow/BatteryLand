-- Older diagnoses do not have a completion timestamp. Do not guess one.
ALTER TABLE domain_analyses ADD COLUMN finished_at INTEGER;
CREATE INDEX events_by_time ON run_events(at);
CREATE INDEX runs_finished ON runs(finished_at) WHERE finished_at IS NOT NULL;
CREATE INDEX models_finished ON model_assets(finished_at) WHERE finished_at IS NOT NULL;
CREATE INDEX diagnoses_finished ON domain_analyses(finished_at) WHERE finished_at IS NOT NULL;

-- The scheduler and the operator panel must see the same queue.
CREATE VIEW compute_tasks AS
    SELECT id, number, 'run' AS kind, name, state, message, created_at AS createdAt, finished_at AS finishedAt,
           epoch, coalesce(json_extract(config, '$.epochs'),0) AS epochs
    FROM runs
    UNION ALL
    SELECT id, 0, 'model', name, state, message, created_at, finished_at, 0, 0
    FROM model_assets
    UNION ALL
    SELECT a.id, 0, 'diagnose', '域诊断 · R' || r.number || ' → S' || s.version,
           a.state, a.message, a.created_at, a.finished_at, 0, 0
    FROM domain_analyses a JOIN runs r ON r.id=a.source_id JOIN split_versions s ON s.id=a.split_id;

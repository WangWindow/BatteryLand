ALTER TABLE instance ADD COLUMN parallelism INTEGER NOT NULL DEFAULT 1 CHECK (parallelism BETWEEN 1 AND 4);

-- Until a device has been assigned, display the requested device. Historical runs are CPU-only.
DROP VIEW compute_tasks;
CREATE VIEW compute_tasks AS
    SELECT id, number, 'run' AS kind, name, state, message, created_at AS createdAt, finished_at AS finishedAt,
           epoch, coalesce(json_extract(config, '$.epochs'),0) AS epochs,
           CASE json_type(environment, '$.gpu')
               WHEN 'object' THEN 'cuda:' || json_extract(environment,'$.gpu.index')
               WHEN 'null' THEN 'cpu'
               ELSE coalesce(json_extract(config, '$.device'), 'cpu')
           END AS device
    FROM runs
    UNION ALL
    SELECT id, 0, 'model', name, state, message, created_at, finished_at, 0, 0, 'cpu'
    FROM model_assets
    UNION ALL
    SELECT a.id, 0, 'diagnose', '域诊断 · R' || r.number || ' → S' || s.version,
           a.state, a.message, a.created_at, a.finished_at, 0, 0, 'cpu'
    FROM domain_analyses a JOIN runs r ON r.id=a.source_id JOIN split_versions s ON s.id=a.split_id;

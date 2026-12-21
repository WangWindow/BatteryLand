-- LP 和 FT 各自计轮。从头训练的对照只沿用 FT 轮数，直接预测不训练。
ALTER TABLE runs ADD COLUMN planned_epochs INTEGER GENERATED ALWAYS AS (
    CASE json_extract(trial, '$.method')
        WHEN 'direct' THEN 0
        WHEN 'staged' THEN json_extract(config, '$.epochs') + coalesce(json_extract(config, '$.head_epochs'), 0)
        ELSE json_extract(config, '$.epochs')
    END
) VIRTUAL;

DROP VIEW compute_tasks;
CREATE VIEW compute_tasks AS
    SELECT id, number, 'run' AS kind, name, state, message, created_at AS createdAt, finished_at AS finishedAt,
           epoch, coalesce(planned_epochs,0) AS epochs,
           CASE json_type(environment, '$.gpu')
               WHEN 'object' THEN 'cuda:' || json_extract(environment,'$.gpu.index')
               WHEN 'null' THEN 'cpu'
               ELSE coalesce(json_extract(config, '$.device'), 'cpu')
           END AS device
    FROM runs
    UNION ALL
    SELECT id, 0, 'model', display_name, state, message, created_at, finished_at, 0, 0, 'cpu' FROM model_catalog
    UNION ALL
    SELECT a.id, 0, 'diagnose', '域诊断 · ' || r.name || ' → ' || coalesce(d.original_name,d.name) ||
           CASE WHEN s.name<>'' AND s.name<>d.name THEN ' · ' || s.name ELSE ' · 划分 ' || s.version END,
           a.state, a.message, a.created_at, a.finished_at, 0, 0, 'auto'
    FROM domain_analyses a JOIN runs r ON r.id=a.source_id JOIN split_versions s ON s.id=a.split_id
    JOIN dataset_versions v ON v.id=s.version_id JOIN datasets d ON d.id=v.dataset_id;

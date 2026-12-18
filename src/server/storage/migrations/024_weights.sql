-- A user-supplied checkpoint is not a synthetic training run. Keep its own ID and provenance.
CREATE TABLE weight_assets (
  number INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  note TEXT NOT NULL,
  config TEXT NOT NULL CHECK(json_valid(config)),
  source_id TEXT REFERENCES runs(id),
  filename TEXT NOT NULL,
  digest TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  normalization TEXT NOT NULL CHECK(normalization IN ('embedded','scaled','identity','finetune')),
  mean REAL,
  scale REAL,
  checkpoint TEXT CHECK(checkpoint IS NULL OR json_valid(checkpoint)),
  state TEXT NOT NULL CHECK(state IN ('queued','preparing','ready','cancelled','failed','interrupted')),
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  finished_at INTEGER,
  device TEXT,
  CHECK ((state IN ('queued','preparing'))=(finished_at IS NULL)),
  CHECK ((state='ready')=(checkpoint IS NOT NULL))
) STRICT;
CREATE INDEX weight_sources ON weight_assets(source_id);
ALTER TABLE experiment_inputs ADD COLUMN weight_id TEXT REFERENCES weight_assets(id);
CREATE INDEX inputs_by_weight ON experiment_inputs(weight_id);

ALTER TABLE pending_removals RENAME TO old_pending_removals;
CREATE TABLE pending_removals (
  kind TEXT NOT NULL CHECK(kind IN ('run','model','weight')),
  id TEXT NOT NULL,
  PRIMARY KEY(kind,id)
) STRICT;
INSERT INTO pending_removals SELECT * FROM old_pending_removals;
DROP TABLE old_pending_removals;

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
    SELECT id, 0, 'model', name, state, message, created_at, finished_at, 0, 0,
           CASE WHEN origin='export' THEN 'auto' ELSE 'cpu' END FROM model_assets
    UNION ALL
    SELECT a.id, 0, 'diagnose', '域诊断 · R' || r.number || ' → S' || s.version,
           a.state, a.message, a.created_at, a.finished_at, 0, 0, 'auto'
    FROM domain_analyses a JOIN runs r ON r.id=a.source_id JOIN split_versions s ON s.id=a.split_id
    UNION ALL
    SELECT id, 0, 'weight', '检查权重 · ' || name, state, message, created_at, finished_at, 0, 0, coalesce(device,'auto')
    FROM weight_assets;

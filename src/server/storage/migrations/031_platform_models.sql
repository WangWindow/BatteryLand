-- deeplatform 把权重保存在实验目录的 checkpoint/ 下，导出来源不再区分 best.npz 和 last.npz。
-- SQLite 不能修改列上的 CHECK 约束：重建 model_assets 和外键引用它的 experiment_inputs。
-- 改名前先移除引用它们的视图，重建后按原定义恢复。
DROP VIEW task_history;
DROP VIEW scheduled_tasks;
DROP VIEW compute_tasks;
DROP VIEW experiment_splits;

CREATE TABLE next_model_assets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('export','upload')),
    source_id TEXT REFERENCES runs(id),
    checkpoint TEXT CHECK (checkpoint IN ('best.npz','last.npz','checkpoint')),
    signature TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued','preparing','ready','failed','cancelled','interrupted')),
    message TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    manifest TEXT CHECK (manifest IS NULL OR json_valid(manifest)),
    files TEXT CHECK (files IS NULL OR json_valid(files)),
    precision TEXT CHECK (precision IN ('fp32', 'int8')),
    CHECK ((origin='export') = (source_id IS NOT NULL AND checkpoint IS NOT NULL))
) STRICT;
INSERT INTO next_model_assets SELECT * FROM model_assets;

CREATE TABLE next_experiment_inputs (
    experiment_id TEXT PRIMARY KEY REFERENCES experiments(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('train','evaluate','transfer','federated')),
    source_id TEXT REFERENCES runs(id),
    asset_id TEXT REFERENCES next_model_assets(id),
    clients TEXT NOT NULL CHECK (json_valid(clients)),
    weight_id TEXT REFERENCES weight_assets(id),
    component_pins TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(component_pins))
) STRICT;
INSERT INTO next_experiment_inputs SELECT * FROM experiment_inputs;

DROP TABLE experiment_inputs;
DROP TABLE model_assets;
ALTER TABLE next_experiment_inputs RENAME TO experiment_inputs;
ALTER TABLE next_model_assets RENAME TO model_assets;

CREATE INDEX model_tasks_by_time ON model_assets(created_at) WHERE finished_at IS NULL;
CREATE UNIQUE INDEX unique_model_requests ON model_assets(signature)
  WHERE state IN ('queued','preparing','ready');
CREATE INDEX models_finished ON model_assets(finished_at) WHERE finished_at IS NOT NULL;
CREATE INDEX inputs_by_source ON experiment_inputs(source_id);
CREATE INDEX inputs_by_asset ON experiment_inputs(asset_id);
CREATE INDEX inputs_by_weight ON experiment_inputs(weight_id);

CREATE VIEW experiment_splits AS
    SELECT id AS experiment_id,split_id FROM experiments
    UNION ALL SELECT i.experiment_id,c.value FROM experiment_inputs i,json_each(i.clients) c;

-- 导出和检查由 deeplatform 在 CPU 上执行，不占用显卡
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
    SELECT id, 0, 'model', name, state, message, created_at, finished_at, 0, 0, 'cpu' FROM model_assets
    UNION ALL
    SELECT a.id, 0, 'diagnose', '域诊断 · R' || r.number || ' → S' || s.version,
           a.state, a.message, a.created_at, a.finished_at, 0, 0, 'auto'
    FROM domain_analyses a JOIN runs r ON r.id=a.source_id JOIN split_versions s ON s.id=a.split_id
    UNION ALL
    SELECT id, 0, 'weight', '检查权重 · ' || name, state, message, created_at, finished_at, 0, 0, coalesce(device,'auto')
    FROM weight_assets;

CREATE VIEW scheduled_tasks AS
    SELECT * FROM compute_tasks
    UNION ALL
    SELECT id,0,'study',name,state,message,created_at,finished_at,completed,total,device FROM study_jobs;

CREATE VIEW task_history AS
    SELECT item.* FROM (
        SELECT id,number,kind,name,state,message,createdAt,finishedAt,epoch,epochs,device,NULL AS sourceId
        FROM scheduled_tasks WHERE finishedAt IS NOT NULL
        UNION ALL
        SELECT id,0,'inspection',name,state,message,created_at,finished_at,completed,total,'cpu',source_id
        FROM finished_inspections
    ) AS item
    WHERE NOT EXISTS (SELECT 1 FROM dismissed_tasks d
          WHERE d.kind=item.kind AND d.id=item.id AND d.finished_at=item.finishedAt);

-- 实验由 deeplatform 执行后，运行目录是唯一的事实来源：每轮指标、预测、权重和产物都从目录里读取。
-- 数据库只保留运行的标识、所属实验、划分、队列状态和进度。
-- 接入平台之前的运行依赖 npz 权重和旧的输入快照，无法再按新方式读取：删除它们及其派生的模型、诊断和上传的权重。

-- compute_tasks 视图引用 weight_assets，改表之前先移除相关的视图，最后按新的定义恢复。
DROP VIEW task_history;
DROP VIEW scheduled_tasks;
DROP VIEW compute_tasks;

UPDATE experiment_inputs SET asset_id=NULL WHERE asset_id IN (
    SELECT id FROM model_assets WHERE source_id IN (SELECT id FROM runs WHERE coalesce(json_extract(environment,'$.engine'),'')<>'deeplatform'));
DELETE FROM model_assets WHERE source_id IN (
    SELECT id FROM runs WHERE coalesce(json_extract(environment,'$.engine'),'')<>'deeplatform');
UPDATE experiment_inputs SET source_id=NULL WHERE source_id IN (
    SELECT id FROM runs WHERE coalesce(json_extract(environment,'$.engine'),'')<>'deeplatform');
DELETE FROM domain_analyses WHERE source_id IN (
    SELECT id FROM runs WHERE coalesce(json_extract(environment,'$.engine'),'')<>'deeplatform');
DELETE FROM run_events WHERE run_id IN (
    SELECT id FROM runs WHERE coalesce(json_extract(environment,'$.engine'),'')<>'deeplatform');
DELETE FROM client_rounds WHERE run_id IN (
    SELECT id FROM runs WHERE coalesce(json_extract(environment,'$.engine'),'')<>'deeplatform');
DELETE FROM epochs WHERE run_id IN (
    SELECT id FROM runs WHERE coalesce(json_extract(environment,'$.engine'),'')<>'deeplatform');
DELETE FROM runs WHERE coalesce(json_extract(environment,'$.engine'),'')<>'deeplatform';

-- npz 权重上传随旧的训练实现一起移除
UPDATE experiment_inputs SET weight_id=NULL;
DROP INDEX inputs_by_weight;
ALTER TABLE experiment_inputs DROP COLUMN weight_id;
DROP TABLE weight_assets;

-- 每轮指标在 metrics.jsonl 里
DROP TABLE epochs;

ALTER TABLE runs DROP COLUMN prepared;
ALTER TABLE runs DROP COLUMN reused;
ALTER TABLE runs DROP COLUMN best_epoch;
ALTER TABLE runs DROP COLUMN validation;
ALTER TABLE runs DROP COLUMN label_mean;
ALTER TABLE runs DROP COLUMN label_scale;
ALTER TABLE runs DROP COLUMN parameters;
ALTER TABLE runs DROP COLUMN metrics;
ALTER TABLE runs DROP COLUMN artifacts;
ALTER TABLE runs DROP COLUMN estimates;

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
    FROM domain_analyses a JOIN runs r ON r.id=a.source_id JOIN split_versions s ON s.id=a.split_id;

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

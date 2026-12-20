-- 同一次迁移提交的对照项共享 series，其他实验只有一条任务。
CREATE TRIGGER one_submission BEFORE INSERT ON runs
WHEN EXISTS (
    SELECT 1 FROM runs r WHERE r.experiment_id=NEW.experiment_id
      AND (NEW.trial IS NULL OR json_extract(NEW.trial,'$.series') IS NULL
        OR json_extract(r.trial,'$.series') IS NOT json_extract(NEW.trial,'$.series')
        OR r.revision<>NEW.revision OR r.submit_key=NEW.submit_key)
)
BEGIN
    SELECT raise(ABORT,'实验已提交');
END;

CREATE TRIGGER submitted_configuration BEFORE UPDATE OF name,split_id,yaml,model ON experiments
WHEN EXISTS (SELECT 1 FROM runs WHERE experiment_id=OLD.id)
BEGIN
    SELECT raise(ABORT,'已提交的实验配置只读');
END;

-- 只替换旧版自动生成的模型名中的运行编号。原名保留给重命名时的并发校验。
CREATE VIEW model_catalog AS
    SELECT a.*,r.number AS run_number,r.name AS source_name,r.split_id AS split_id,
      CASE WHEN a.origin='export' AND a.name GLOB
        ('R' || r.number || ' · ' || json_extract(r.config,'$.model') || ' · 第 [0-9]* 轮 · ' || upper(a.precision))
        THEN r.name || substr(a.name,length('R' || r.number)+1)
        ELSE a.name END AS display_name
    FROM model_assets a LEFT JOIN runs r ON a.source_id=r.id;

-- 任务面板中的域诊断直接显示源实验和目标数据。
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
    SELECT id, 0, 'model', display_name, state, message, created_at, finished_at, 0, 0, 'cpu' FROM model_catalog
    UNION ALL
    SELECT a.id, 0, 'diagnose', '域诊断 · ' || r.name || ' → ' || coalesce(d.original_name,d.name) ||
           CASE WHEN s.name<>'' AND s.name<>d.name THEN ' · ' || s.name ELSE ' · 划分 ' || s.version END,
           a.state, a.message, a.created_at, a.finished_at, 0, 0, 'auto'
    FROM domain_analyses a JOIN runs r ON r.id=a.source_id JOIN split_versions s ON s.id=a.split_id
    JOIN dataset_versions v ON v.id=s.version_id JOIN datasets d ON d.id=v.dataset_id;

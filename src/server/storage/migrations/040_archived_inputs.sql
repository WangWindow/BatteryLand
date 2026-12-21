-- A removed prerequisite leaves its name in the experiment history, never a live resource link.
ALTER TABLE experiment_inputs ADD COLUMN removed_input TEXT;
-- Transfer sources are standalone baselines. Retain membership for leakage checks on derived weights.
ALTER TABLE experiment_inputs ADD COLUMN source_split_id TEXT REFERENCES split_versions(id);
CREATE INDEX retained_source_splits ON experiment_inputs(source_split_id) WHERE source_split_id IS NOT NULL;

-- Only live users prevent changes. Historical members still have to survive a change or deletion.
CREATE VIEW split_access AS
SELECT u.id,
  (SELECT count(DISTINCT e.id) FROM experiment_splits x JOIN experiments e ON e.id=x.experiment_id
    WHERE x.split_id=u.id AND e.archived=0) AS experiments,
  (SELECT count(*) FROM run_splits x JOIN runs r ON r.id=x.run_id JOIN experiments e ON e.id=r.experiment_id
    WHERE x.split_id=u.id AND e.archived=0) AS runs,
  (SELECT count(*) FROM domain_analyses WHERE split_id=u.id AND state IN ('queued','preparing')) AS analyses,
  (u.experiments>0 OR u.runs>0 OR u.analyses>0 OR EXISTS(
    SELECT 1 FROM experiment_inputs i WHERE i.source_split_id=u.id)) AS retained
FROM split_usage u;

-- A completed run already has its own name, revision, YAML, resolved inputs and results.
-- Keep the origin ID for provenance even after deleting the editable experiment.
DROP INDEX runs_by_experiment;
DROP INDEX runs_by_revision;
ALTER TABLE runs ADD COLUMN origin_id TEXT NOT NULL DEFAULT '';
UPDATE runs SET origin_id=experiment_id;
ALTER TABLE runs DROP COLUMN experiment_id;
ALTER TABLE runs RENAME COLUMN origin_id TO experiment_id;
CREATE INDEX runs_by_experiment ON runs(experiment_id,number);
CREATE INDEX runs_by_revision ON runs(experiment_id,revision,number);
CREATE INDEX runs_by_split ON runs(split_id);
CREATE INDEX runs_by_asset ON runs(json_extract(config,'$.model_asset_id'));
CREATE INDEX runs_by_source ON runs(json_extract(config,'$.source_run_id'));
CREATE INDEX runs_by_weight ON runs(json_extract(config,'$.weight_run_id'));
ALTER TABLE instance ADD COLUMN last_run INTEGER NOT NULL DEFAULT 0;
UPDATE instance SET last_run=coalesce((SELECT max(number) FROM runs),0);

-- Resolve current bindings at save time. Historical YAML and the additional client
-- dependencies recorded with older revisions are never rewritten.
CREATE TABLE experiment_inputs (
    experiment_id TEXT PRIMARY KEY REFERENCES experiments(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('train','evaluate','transfer','federated')),
    source_id TEXT REFERENCES runs(id),
    asset_id TEXT REFERENCES model_assets(id),
    clients TEXT NOT NULL CHECK (json_valid(clients))
) STRICT;
CREATE INDEX inputs_by_source ON experiment_inputs(source_id);
CREATE INDEX inputs_by_asset ON experiment_inputs(asset_id);
CREATE INDEX experiments_by_split ON experiments(split_id);

-- A split used only by past runs/revisions is no longer a choice for new work.
-- Keep its immutable membership for result inspection and overlap detection.
ALTER TABLE split_versions ADD COLUMN removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0,1));
ALTER TABLE dataset_versions ADD COLUMN removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0,1));
ALTER TABLE datasets ADD COLUMN original_name TEXT;
DROP INDEX split_label;
CREATE UNIQUE INDEX split_label ON split_versions(version_id,name COLLATE NOCASE) WHERE name<>'' AND removed=0;
CREATE VIEW experiment_splits AS
    SELECT id AS experiment_id,split_id FROM experiments
    UNION ALL SELECT i.experiment_id,c.value FROM experiment_inputs i,json_each(i.clients) c;

CREATE VIEW run_splits AS
    SELECT id AS run_id,split_id FROM runs
    UNION ALL SELECT r.id,json_extract(c.value,'$.splitId') FROM runs r,json_each(r.clients) c
    WHERE r.clients IS NOT NULL AND json_extract(c.value,'$.splitId')<>r.split_id;
DROP VIEW split_usage;
CREATE VIEW split_usage AS
    SELECT s.id,
      (SELECT count(*) FROM (
        SELECT experiment_id FROM experiment_revisions WHERE split_id=s.id
        UNION SELECT experiment_id FROM client_dependencies WHERE split_id=s.id
      )) AS experiments,
      (SELECT count(*) FROM domain_analyses WHERE split_id=s.id) AS analyses,
      (SELECT count(*) FROM run_splits WHERE split_id=s.id) AS runs
    FROM split_versions s;

-- Record the intent to remove files in the same commit as deleting their database owner.
CREATE TABLE pending_removals (
    kind TEXT NOT NULL CHECK (kind IN ('run','model')),
    id TEXT NOT NULL,
    PRIMARY KEY(kind,id)
) STRICT;

-- A removed version must not silently reassign its display number to new inputs.
ALTER TABLE datasets ADD COLUMN last_version INTEGER NOT NULL DEFAULT 0;
UPDATE datasets SET last_version=coalesce((SELECT max(version) FROM dataset_versions v WHERE v.dataset_id=datasets.id),0);
ALTER TABLE dataset_versions ADD COLUMN last_split INTEGER NOT NULL DEFAULT 0;
UPDATE dataset_versions SET last_split=coalesce((SELECT max(version) FROM split_versions s WHERE s.version_id=dataset_versions.id),0);
ALTER TABLE split_versions ADD COLUMN name TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX split_label ON split_versions(version_id,name COLLATE NOCASE) WHERE name <> '';

-- Additional Flower clients are part of the revision even when the primary split changes later.
CREATE TABLE client_dependencies (
    split_id TEXT NOT NULL REFERENCES split_versions(id),
    experiment_id TEXT NOT NULL REFERENCES experiments(id),
    PRIMARY KEY (split_id,experiment_id)
) STRICT;
CREATE INDEX revisions_by_split ON experiment_revisions(split_id,experiment_id);
CREATE INDEX analyses_by_split ON domain_analyses(split_id);
CREATE VIEW split_usage AS
  SELECT s.id,
    (SELECT count(*) FROM (
        SELECT experiment_id FROM experiment_revisions WHERE split_id=s.id
        UNION SELECT experiment_id FROM client_dependencies WHERE split_id=s.id
    )) AS experiments,
    (SELECT count(*) FROM domain_analyses WHERE split_id=s.id) AS analyses
  FROM split_versions s;

-- Imported checkpoints own their files. They never create a run, split or experiment.
CREATE TABLE imported_weights (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    signature TEXT NOT NULL UNIQUE,
    config TEXT NOT NULL CHECK (json_valid(config)),
    metadata TEXT NOT NULL CHECK (json_valid(metadata)),
    created_at INTEGER NOT NULL
) STRICT;
ALTER TABLE experiment_inputs ADD COLUMN weight_id TEXT REFERENCES imported_weights(id);
CREATE INDEX inputs_by_weight ON experiment_inputs(weight_id);

-- An exported graph has exactly one parent, either a run or an imported checkpoint.
-- Preserve the existing graph references while replacing the old source constraint.
CREATE TEMP TABLE saved_graphs AS SELECT * FROM model_assets;
CREATE TEMP TABLE saved_links AS SELECT experiment_id,asset_id FROM experiment_inputs WHERE asset_id IS NOT NULL;
UPDATE experiment_inputs SET asset_id=NULL WHERE asset_id IS NOT NULL;
DROP VIEW model_catalog;
DROP TABLE model_assets;
CREATE TABLE model_assets (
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
    precision TEXT CHECK (precision IN ('fp32','fp16','int8')),
    weight_id TEXT REFERENCES imported_weights(id),
    inspection TEXT CHECK (inspection IS NULL OR json_valid(inspection)),
    CHECK (source_id IS NULL OR weight_id IS NULL),
    CHECK ((origin='export') = (coalesce(source_id,weight_id) IS NOT NULL AND checkpoint IS NOT NULL))
) STRICT;
INSERT INTO model_assets SELECT *,NULL,NULL FROM saved_graphs;
UPDATE experiment_inputs SET asset_id=s.asset_id FROM saved_links s WHERE experiment_inputs.experiment_id=s.experiment_id;
DROP TABLE saved_graphs;
DROP TABLE saved_links;
CREATE INDEX model_tasks_by_time ON model_assets(created_at) WHERE finished_at IS NULL;
CREATE UNIQUE INDEX unique_model_requests ON model_assets(signature)
  WHERE state IN ('queued','preparing','ready');
CREATE INDEX models_finished ON model_assets(finished_at) WHERE finished_at IS NOT NULL;
CREATE INDEX models_by_weight ON model_assets(weight_id);

CREATE VIEW model_catalog AS
    SELECT a.*,r.number AS run_number,coalesce(r.name,w.name) AS source_name,r.split_id AS split_id,
      CASE WHEN a.origin='export' AND a.name GLOB
        ('R' || r.number || ' · ' || json_extract(r.config,'$.model') || ' · 第 [0-9]* 轮 · ' || upper(a.precision))
        THEN r.name || substr(a.name,length('R' || r.number)+1)
        ELSE a.name END AS display_name
    FROM model_assets a LEFT JOIN runs r ON a.source_id=r.id LEFT JOIN imported_weights w ON a.weight_id=w.id;

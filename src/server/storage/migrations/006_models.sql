-- Source weights remain immutable. Exported bundles and uploaded graphs are content-verified.
CREATE TABLE model_assets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('export','upload')),
    source_id TEXT REFERENCES runs(id),
    checkpoint TEXT CHECK (checkpoint IN ('best.npz','last.npz')),
    signature TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('queued','preparing','ready','failed','cancelled','interrupted')),
    message TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    manifest TEXT CHECK (manifest IS NULL OR json_valid(manifest)),
    files TEXT CHECK (files IS NULL OR json_valid(files)),
    CHECK ((origin='export') = (source_id IS NOT NULL AND checkpoint IS NOT NULL))
) STRICT;

CREATE INDEX model_tasks_by_time ON model_assets(created_at) WHERE finished_at IS NULL;
CREATE UNIQUE INDEX unique_model_requests ON model_assets(signature)
  WHERE state IN ('queued','preparing','ready');

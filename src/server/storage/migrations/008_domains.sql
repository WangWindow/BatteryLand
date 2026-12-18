-- Reuse a completed diagnostic for the same immutable inputs and feature method.
CREATE TABLE domain_analyses (
    id TEXT PRIMARY KEY,
    signature TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    source_id TEXT NOT NULL REFERENCES runs(id),
    split_id TEXT NOT NULL REFERENCES split_versions(id),
    spec TEXT NOT NULL CHECK (json_valid(spec)),
    state TEXT NOT NULL CHECK (state IN ('queued','preparing','ready','interrupted','cancelled','failed')),
    message TEXT NOT NULL,
    result TEXT CHECK (result IS NULL OR json_valid(result))
) STRICT;
CREATE UNIQUE INDEX current_domain_report ON domain_analyses(signature) WHERE state IN ('queued','preparing','ready');
CREATE INDEX pending_domains ON domain_analyses(created_at) WHERE state='queued';

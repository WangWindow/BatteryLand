-- Uploaded source remains immutable even when a newer revision becomes active.
CREATE TABLE component_sources (
  digest TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  source TEXT NOT NULL,
  declaration TEXT NOT NULL CHECK(json_valid(declaration)),
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX component_history ON component_sources(
  json_extract(declaration,'$.scope'),json_extract(declaration,'$.type') COLLATE NOCASE,created_at
);
CREATE TABLE component_states (
  binding TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK(state IN ('enabled','disabled','deleted')),
  digest TEXT REFERENCES component_sources(digest),
  updated_at INTEGER NOT NULL
) STRICT;
ALTER TABLE experiment_inputs ADD COLUMN component_pins TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(component_pins));

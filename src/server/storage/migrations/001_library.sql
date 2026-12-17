CREATE TABLE instance (
    id TEXT PRIMARY KEY
) STRICT;

CREATE TABLE sources (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    path TEXT NOT NULL UNIQUE,
    scanned_at INTEGER NOT NULL,
    issue TEXT
) STRICT;

CREATE TABLE files (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
    group_name TEXT NOT NULL,
    name TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    modified_at INTEGER NOT NULL,
    cycles INTEGER,
    label_file TEXT,
    label_key TEXT,
    raw_label REAL,
    copies INTEGER NOT NULL,
    selected INTEGER NOT NULL DEFAULT 0 CHECK (selected IN (0, 1)),
    UNIQUE(source_id, group_name, name)
) STRICT;

CREATE INDEX files_by_name ON files(source_id, name COLLATE NOCASE);
CREATE INDEX files_by_selection ON files(source_id, selected);

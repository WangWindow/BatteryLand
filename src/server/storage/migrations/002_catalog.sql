-- A profile belongs to bytes. Labels and paths remain on each source record.
CREATE TABLE cell_profiles (
    digest TEXT PRIMARY KEY,
    cell_key TEXT,
    material TEXT NOT NULL,
    form TEXT NOT NULL,
    nominal_ah REAL,
    capacity_band TEXT NOT NULL,
    temperature_min REAL,
    temperature_max REAL,
    issue_count INTEGER NOT NULL,
    metadata TEXT NOT NULL CHECK (json_valid(metadata)),
    quality TEXT NOT NULL CHECK (json_valid(quality))
) STRICT;

CREATE INDEX cell_profiles_by_key ON cell_profiles(cell_key) WHERE cell_key IS NOT NULL;

CREATE TABLE file_reviews (
    file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    digest TEXT REFERENCES cell_profiles(digest),
    error TEXT,
    checked_at INTEGER NOT NULL,
    CHECK ((digest IS NULL) <> (error IS NULL))
) STRICT;

CREATE INDEX file_reviews_by_digest ON file_reviews(digest);

-- Version records are retained even if the registered source is later removed.
CREATE TABLE datasets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE dataset_versions (
    id TEXT PRIMARY KEY,
    dataset_id TEXT NOT NULL REFERENCES datasets(id),
    version INTEGER NOT NULL,
    source_id TEXT NOT NULL,
    source_name TEXT NOT NULL,
    scanned_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    signature TEXT NOT NULL,
    UNIQUE (dataset_id, version),
    UNIQUE (dataset_id, signature)
) STRICT;

CREATE TABLE dataset_members (
    version_id TEXT NOT NULL REFERENCES dataset_versions(id),
    file_id TEXT NOT NULL,
    group_name TEXT NOT NULL,
    name TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    digest TEXT NOT NULL REFERENCES cell_profiles(digest),
    cycles INTEGER,
    raw_label REAL,
    label_file TEXT,
    label_key TEXT,
    PRIMARY KEY (version_id, file_id)
) STRICT;

CREATE INDEX dataset_members_by_digest ON dataset_members(digest);

CREATE TABLE split_versions (
    id TEXT PRIMARY KEY,
    version_id TEXT NOT NULL REFERENCES dataset_versions(id),
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    parameters TEXT NOT NULL CHECK (json_valid(parameters)),
    signature TEXT NOT NULL,
    UNIQUE (version_id, version),
    UNIQUE (version_id, signature),
    UNIQUE (id, version_id)
) STRICT;

CREATE TABLE split_members (
    split_id TEXT NOT NULL,
    version_id TEXT NOT NULL,
    file_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('train','validation','test','excluded')),
    reason TEXT NOT NULL,
    group_key TEXT NOT NULL,
    PRIMARY KEY (split_id, file_id),
    FOREIGN KEY (split_id, version_id) REFERENCES split_versions(id, version_id),
    FOREIGN KEY (version_id, file_id) REFERENCES dataset_members(version_id, file_id)
) STRICT;

-- One included observation per identity group, even under a manual assignment.
CREATE UNIQUE INDEX included_split_member ON split_members(split_id, group_key) WHERE role <> 'excluded';

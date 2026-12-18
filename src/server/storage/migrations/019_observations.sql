-- Keep sampled and full trajectories off the hot path for catalog and file queries.
CREATE TABLE cell_observations (
    digest TEXT PRIMARY KEY REFERENCES cell_profiles(digest) ON DELETE CASCADE,
    audit TEXT NOT NULL CHECK (json_valid(audit)),
    max_cycle REAL,
    first_ah REAL,
    valid_points INTEGER NOT NULL,
    sample TEXT NOT NULL CHECK (json_valid(sample)),
    trajectory TEXT NOT NULL CHECK (json_valid(trajectory))
) STRICT;

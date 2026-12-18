-- A submitted transfer plan creates a chronological group of independent runs.
ALTER TABLE runs ADD COLUMN trial TEXT CHECK (trial IS NULL OR json_valid(trial));
CREATE INDEX runs_by_series ON runs(json_extract(trial,'$.series'),number) WHERE trial IS NOT NULL;

-- Existing versions have a single source. A merged version preserves each member's original lookup root.
ALTER TABLE dataset_members ADD COLUMN source_id TEXT;
UPDATE dataset_members SET source_id=(SELECT v.source_id FROM dataset_versions v WHERE v.id=version_id);
CREATE INDEX dataset_member_source ON dataset_members(source_id,version_id);
ALTER TABLE dataset_versions ADD COLUMN merged_from TEXT;

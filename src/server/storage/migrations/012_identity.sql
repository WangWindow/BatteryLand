-- Populated in the migration transaction using the same Unicode normalization as new imports.
ALTER TABLE files ADD COLUMN name_key TEXT NOT NULL DEFAULT '';
ALTER TABLE dataset_members ADD COLUMN name_key TEXT NOT NULL DEFAULT '';
CREATE INDEX files_normalized_name ON files(name_key);
CREATE INDEX members_by_identity ON split_members(split_id,group_key);

-- A chosen cell also carries the other names and identifiers linked to it in its saved split.
-- Report its representative file just once, even if several kinds of evidence match.
CREATE VIEW participating_cells AS
    SELECT a.split_id,a.file_id,a.role,m.digest,m.name_key,p.cell_key
    FROM split_members a JOIN split_members family
      ON family.split_id=a.split_id AND family.group_key=a.group_key
    JOIN dataset_members m ON m.version_id=family.version_id AND m.file_id=family.file_id
    JOIN cell_profiles p ON p.digest=m.digest
    WHERE a.role<>'excluded';

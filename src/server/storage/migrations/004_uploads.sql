ALTER TABLE sources ADD COLUMN origin TEXT NOT NULL DEFAULT 'directory'
    CHECK (origin IN ('directory','upload'));

-- A pending directory is unpublished or was explicitly removed. Live sources are never swept.
CREATE TABLE pending_uploads (
    id TEXT PRIMARY KEY
) STRICT;

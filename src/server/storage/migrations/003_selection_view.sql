-- A selection may span multiple queries. The saved view is context, never a membership rule.
ALTER TABLE dataset_versions ADD COLUMN selection_view TEXT CHECK (selection_view IS NULL OR json_valid(selection_view));
CREATE UNIQUE INDEX dataset_members_by_path ON dataset_members(version_id,group_name,name);

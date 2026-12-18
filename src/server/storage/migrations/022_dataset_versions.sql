-- Imported and merged datasets also allocate a first version.
UPDATE datasets SET last_version=max(last_version,coalesce(
  (SELECT max(v.version) FROM dataset_versions v WHERE v.dataset_id=datasets.id),0));
CREATE INDEX files_for_import ON files(name);

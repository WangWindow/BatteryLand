-- Revisions are immutable. A run preserves the YAML but may append its trial name
-- to the draft name, so legacy run-only revisions deliberately leave the name unknown.
CREATE TABLE experiment_revisions (
    experiment_id TEXT NOT NULL REFERENCES experiments(id),
    revision INTEGER NOT NULL CHECK (revision>0),
    name TEXT,
    yaml TEXT NOT NULL,
    split_id TEXT NOT NULL REFERENCES split_versions(id),
    model TEXT NOT NULL,
    recorded_at INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('create','edit','archive','restore','retained','run')),
    PRIMARY KEY (experiment_id,revision)
) STRICT;
CREATE INDEX runs_by_revision ON runs(experiment_id,revision,number);

INSERT INTO experiment_revisions
    SELECT id,revision,name,yaml,split_id,model,updated_at,'retained' FROM experiments;

INSERT INTO experiment_revisions
    SELECT r.experiment_id,r.revision,NULL,r.yaml,r.split_id,json_extract(r.config,'$.model'),min(r.created_at),'run'
    FROM runs r JOIN experiments e ON e.id=r.experiment_id
    WHERE r.revision<e.revision GROUP BY r.experiment_id,r.revision;

CREATE TRIGGER record_experiment AFTER INSERT ON experiments
BEGIN
    INSERT INTO experiment_revisions VALUES
        (NEW.id,NEW.revision,NEW.name,NEW.yaml,NEW.split_id,NEW.model,NEW.updated_at,'create');
END;

CREATE TRIGGER record_revision AFTER UPDATE OF revision ON experiments
BEGIN
    INSERT INTO experiment_revisions VALUES
        (NEW.id,NEW.revision,NEW.name,NEW.yaml,NEW.split_id,NEW.model,NEW.updated_at,
            CASE WHEN NEW.archived>OLD.archived THEN 'archive'
                 WHEN NEW.archived<OLD.archived THEN 'restore'
                 ELSE 'edit' END);
END;

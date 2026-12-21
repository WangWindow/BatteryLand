-- The task component can vary within one execution workflow.
ALTER TABLE experiment_inputs ADD COLUMN task_type TEXT;

-- A registration may disappear or change version. Only the experiment owns this index.
CREATE TABLE experiment_components (
    binding TEXT NOT NULL,
    experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
    PRIMARY KEY(binding,experiment_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX components_by_experiment ON experiment_components(experiment_id);

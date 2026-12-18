-- Uploaded graphs need not advertise how their internal weights are stored.
ALTER TABLE model_assets ADD COLUMN precision TEXT CHECK (precision IN ('fp32', 'int8'));
UPDATE model_assets SET precision = 'fp32' WHERE origin = 'export';

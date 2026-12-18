-- Older rounds did not evaluate the aggregate model against client test groups.
ALTER TABLE client_rounds ADD COLUMN test REAL CHECK(test IS NULL OR test>=0);

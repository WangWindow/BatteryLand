-- Published splits are immutable. Materialize their sizes once rather than grouping all
-- membership rows on every queue poll, digest check and history page.
CREATE TABLE split_counts (
    split_id TEXT PRIMARY KEY REFERENCES split_versions(id),
    train INTEGER NOT NULL,
    validation INTEGER NOT NULL,
    test INTEGER NOT NULL,
    excluded INTEGER NOT NULL
) STRICT;
INSERT INTO split_counts(split_id,train,validation,test,excluded)
    SELECT split_id,sum(role='train'),sum(role='validation'),sum(role='test'),sum(role='excluded')
    FROM split_members GROUP BY split_id;
CREATE INDEX comparable_runs ON runs(test_key,number) WHERE state='succeeded';

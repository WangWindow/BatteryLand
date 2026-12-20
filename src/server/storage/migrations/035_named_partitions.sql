-- 不同名称的划分可以暂时有完全相同的成员，复制以后再分别编辑。
-- 只重建划分元数据，子表保留原来的 id 和成员，事务提交时校验外键。
PRAGMA defer_foreign_keys=ON;
CREATE TEMP TABLE saved_splits AS SELECT * FROM split_versions;
DROP TABLE split_versions;
CREATE TABLE split_versions (
    id TEXT PRIMARY KEY,
    version_id TEXT NOT NULL REFERENCES dataset_versions(id),
    version INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    parameters TEXT NOT NULL CHECK (json_valid(parameters)),
    signature TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0,1)),
    binding TEXT NOT NULL DEFAULT '',
    UNIQUE (version_id,version),
    UNIQUE (id,version_id)
) STRICT;
INSERT INTO split_versions SELECT id,version_id,version,created_at,parameters,signature,name,removed,binding FROM saved_splits;
DROP TABLE saved_splits;
CREATE UNIQUE INDEX split_label ON split_versions(version_id,name COLLATE NOCASE) WHERE name<>'' AND removed=0;
CREATE UNIQUE INDEX split_binding ON split_versions(binding COLLATE NOCASE) WHERE binding<>'';
CREATE INDEX split_content ON split_versions(version_id,signature);

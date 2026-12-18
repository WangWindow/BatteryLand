-- Reports keep immutable file and model references, with no links to mutable selections.
CREATE TABLE study_jobs (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('queued','preparing','ready','interrupted','cancelled','failed')),
    message TEXT NOT NULL,
    device TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    finished_at INTEGER,
    spec TEXT NOT NULL CHECK(json_valid(spec)),
    network TEXT,
    inputs TEXT NOT NULL CHECK(json_valid(inputs)),
    issues TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(issues)),
    result TEXT CHECK(result IS NULL OR json_valid(result)),
    total INTEGER NOT NULL,
    completed INTEGER NOT NULL DEFAULT 0,
    reused INTEGER NOT NULL DEFAULT 0,
    failed INTEGER NOT NULL DEFAULT 0
) STRICT;
CREATE INDEX study_created ON study_jobs(created_at DESC);

CREATE TABLE study_digests(
    file_id TEXT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    digest TEXT NOT NULL
) STRICT;

CREATE VIEW scheduled_tasks AS
    SELECT * FROM compute_tasks
    UNION ALL
    SELECT id,0,'study',name,state,message,created_at,finished_at,completed,total,device FROM study_jobs;

DROP VIEW task_history;
CREATE VIEW task_history AS
    SELECT item.* FROM (
        SELECT id,number,kind,name,state,message,createdAt,finishedAt,epoch,epochs,device,NULL AS sourceId
        FROM scheduled_tasks WHERE finishedAt IS NOT NULL
        UNION ALL
        SELECT id,0,'inspection',name,state,message,created_at,finished_at,completed,total,'cpu',source_id
        FROM finished_inspections
    ) AS item
    WHERE NOT EXISTS (SELECT 1 FROM dismissed_tasks d
          WHERE d.kind=item.kind AND d.id=item.id AND d.finished_at=item.finishedAt);

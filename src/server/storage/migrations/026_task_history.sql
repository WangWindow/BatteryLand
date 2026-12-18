-- Completed entries can leave the scheduler without deleting scientific records or artifacts.
CREATE TABLE finished_inspections (
    id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL,
    name TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('succeeded','cancelled','failed')),
    message TEXT NOT NULL,
    completed INTEGER NOT NULL,
    total INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    finished_at INTEGER NOT NULL
) STRICT;

CREATE TABLE dismissed_tasks (
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    finished_at INTEGER NOT NULL,
    PRIMARY KEY(kind,id)
) STRICT;

CREATE VIEW task_history AS
    SELECT item.* FROM (
        SELECT id,number,kind,name,state,message,createdAt,finishedAt,epoch,epochs,device,NULL AS sourceId
        FROM compute_tasks WHERE finishedAt IS NOT NULL
        UNION ALL
        SELECT id,0,'inspection',name,state,message,created_at,finished_at,completed,total,'cpu',source_id
        FROM finished_inspections
    ) AS item
    WHERE NOT EXISTS (SELECT 1 FROM dismissed_tasks d
          WHERE d.kind=item.kind AND d.id=item.id AND d.finished_at=item.finishedAt);

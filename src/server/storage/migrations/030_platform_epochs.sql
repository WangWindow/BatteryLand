-- deeplatform 的训练任务每轮记录损失和各分组的指标，不计算训练集 MAE。
ALTER TABLE epochs RENAME TO previous_epochs;
CREATE TABLE epochs (
    run_id TEXT NOT NULL REFERENCES runs(id),
    epoch INTEGER NOT NULL,
    loss REAL NOT NULL,
    training REAL,
    validation REAL,
    PRIMARY KEY (run_id, epoch)
) STRICT;
INSERT INTO epochs SELECT * FROM previous_epochs;
DROP TABLE previous_epochs;

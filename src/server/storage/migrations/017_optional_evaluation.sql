-- Validation is absent, not zero, for a training-only split or client.
ALTER TABLE epochs RENAME TO previous_epochs;
CREATE TABLE epochs (
    run_id TEXT NOT NULL REFERENCES runs(id),
    epoch INTEGER NOT NULL,
    loss REAL NOT NULL,
    training REAL NOT NULL,
    validation REAL,
    PRIMARY KEY (run_id, epoch)
) STRICT;
INSERT INTO epochs SELECT * FROM previous_epochs;
DROP TABLE previous_epochs;

ALTER TABLE client_rounds RENAME TO previous_client_rounds;
CREATE TABLE client_rounds (
    run_id TEXT NOT NULL REFERENCES runs(id),
    epoch INTEGER NOT NULL,
    client INTEGER NOT NULL,
    loss REAL NOT NULL,
    local_mae REAL NOT NULL,
    training REAL NOT NULL,
    validation REAL,
    PRIMARY KEY (run_id, epoch, client)
) STRICT;
INSERT INTO client_rounds SELECT * FROM previous_client_rounds;
DROP TABLE previous_client_rounds;

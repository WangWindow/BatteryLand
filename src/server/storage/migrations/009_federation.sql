-- Only non-private, single-machine Flower simulations use these records.
ALTER TABLE runs ADD COLUMN clients TEXT CHECK (clients IS NULL OR json_valid(clients));
CREATE TABLE client_rounds (
    run_id TEXT NOT NULL REFERENCES runs(id),
    epoch INTEGER NOT NULL,
    client INTEGER NOT NULL,
    loss REAL NOT NULL,
    local_mae REAL NOT NULL,
    training REAL NOT NULL,
    validation REAL NOT NULL,
    PRIMARY KEY (run_id, epoch, client)
) STRICT;

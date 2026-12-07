#!/usr/bin/env bash
# Rehearse database migrations on a consistent copy of a live data directory.
# Usage: scripts/rehearse-migration.sh <data-dir> [work-dir]
set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
source_data=${1:?usage: scripts/rehearse-migration.sh <data-dir> [work-dir]}
work=${2:-/tmp/opencode/bl-migration-rehearsal}

source_data=$(cd "$source_data" && pwd)
if [[ ! -f "$source_data/platform.sqlite" ]]; then
    echo "No platform.sqlite under $source_data" >&2
    exit 1
fi
if [[ "$work" == "$source_data"* ]]; then
    echo "The rehearsal work directory must be outside the live data directory" >&2
    exit 1
fi
if [[ -e "$work/platform.sqlite" ]]; then
    echo "$work/platform.sqlite already exists; choose an empty work directory" >&2
    exit 1
fi

mkdir -p "$work"
python3 - "$source_data/platform.sqlite" "$work/platform.sqlite" <<'PY'
import sqlite3
import sys

source = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
target = sqlite3.connect(sys.argv[2])
try:
    source.backup(target)
finally:
    target.close()
    source.close()
PY

if [[ -d "$source_data/checkpoints" ]]; then
    cp -a "$source_data/checkpoints" "$work/checkpoints"
fi

cd "$root"
.venv/bin/python - "$work" <<'PY'
import sys
from pathlib import Path

from batteryland.db.database import Database

data_dir = Path(sys.argv[1])
database = Database(data_dir / "platform.sqlite")
database.initialize()
with database.engine.connect() as connection:
    revision = connection.exec_driver_sql("SELECT version_num FROM alembic_version").scalar()
    integrity = connection.exec_driver_sql("PRAGMA integrity_check").scalar()
    foreign_keys = connection.exec_driver_sql("PRAGMA foreign_key_check").all()
database.engine.dispose()
backups = sorted((data_dir / "backups").glob("platform-*-pre-*.sqlite"))
print(f"revision: {revision}")
print(f"integrity: {integrity}")
print(f"foreign key violations: {len(foreign_keys)}")
for backup in backups:
    print(f"backup: {backup}")
PY

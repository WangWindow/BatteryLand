"""The unit of work shared by the analysis queue, preparation and storage."""

from __future__ import annotations

import threading
from dataclasses import dataclass, field
from pathlib import Path

from batteryland.db.contracts import Record

ON_DEMAND = 0
BULK = 1


def file_stamp(path: Path) -> list[int]:
    stat = path.stat()
    return [stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns]


@dataclass
class AnalysisTask:
    key: tuple
    request: Record
    priority: int
    sequence: int
    battery_id: str | None = None
    job_id: str | None = None
    event: threading.Event = field(default_factory=threading.Event)
    started: bool = False
    finished: bool = False
    error: str | None = None

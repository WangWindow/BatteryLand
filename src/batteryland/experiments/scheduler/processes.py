"""One-backend runtime lease for the local dispatch directory."""

import fcntl
import os
from pathlib import Path

from batteryland.common.errors import DomainError


class RuntimeLease:
    def __init__(self, root: Path) -> None:
        root.mkdir(parents=True, exist_ok=True)
        self.descriptor = os.open(
            root / ".backend.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600
        )
        try:
            fcntl.flock(self.descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as exc:
            os.close(self.descriptor)
            raise DomainError("conflict", "Another backend owns this runtime directory") from exc

    def close(self) -> None:
        if self.descriptor >= 0:
            os.close(self.descriptor)
            self.descriptor = -1

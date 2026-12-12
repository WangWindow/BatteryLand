"""Client-mode connection settings shared by the runner and the client task.

The runner resolves the server URL, room id, client name and join secret from
its arguments and environment, then activates one :class:`ClientConnection` for
this interpreter.  The task cannot receive constructor arguments from
``Frame``, so this process-local activation is how the two modules meet.  The
join secret never travels on a command line.
"""

from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlsplit

from batteryland.common.environment import FEDERATED_JOIN_SECRET_ENV

JOIN_SECRET_ENV = FEDERATED_JOIN_SECRET_ENV


@dataclass(frozen=True, slots=True)
class ClientConnection:
    """Where one client joins and which name it uses in the room."""

    server: str
    room: str
    client: str
    join_secret: str

    def __post_init__(self) -> None:
        for label, value in (
            ("server", self.server),
            ("room", self.room),
            ("client", self.client),
        ):
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"Federated client {label} must be a non-empty string")
        parts = urlsplit(self.server)
        if parts.scheme not in {"http", "https"} or not parts.netloc:
            raise ValueError(f"Federated server URL must be an http(s) URL: {self.server!r}")
        if not isinstance(self.join_secret, str) or not self.join_secret:
            raise ValueError("Federated join secret must not be empty")


_current: ClientConnection | None = None


def activate(connection: ClientConnection) -> None:
    """Make one connection available to the client task built by ``Frame``."""
    global _current
    _current = connection


def current() -> ClientConnection:
    """Return the activated connection or explain that client mode is missing."""
    if _current is None:
        raise RuntimeError(
            "Federated client mode is not configured; start the run through "
            "federated/runner.py with --server, --room and --client"
        )
    return _current

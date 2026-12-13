"""Start the real federated server module through the managed process."""

from __future__ import annotations

import socket
from pathlib import Path

from batteryland.app.config import Settings
from batteryland.federated_server.manager import FederatedServerProcess


def _free_port() -> int:
    with socket.socket() as bound:
        bound.bind(("127.0.0.1", 0))
        return bound.getsockname()[1]


def test_the_managed_server_starts_reports_no_rooms_and_stops(tmp_path: Path) -> None:
    port = _free_port()
    settings = Settings(data_dir=tmp_path / "state", federated_server_port=port)
    server = FederatedServerProcess(settings)
    try:
        server.start()

        status = server.status()
        assert status.state == "running", status.error
        assert status.url == f"http://127.0.0.1:{port}"
        assert status.error is None
        assert status.rooms == ()
        connection = server.connection()
        assert connection is not None
        assert connection[0] == f"http://127.0.0.1:{port}"
        assert connection[1]
        assert (settings.data_dir / "federated-server").is_dir()
    finally:
        server.stop()

    stopped = server.status()
    assert stopped.state == "stopped"
    assert stopped.url is None
    assert stopped.rooms == ()
    assert server.connection() is None

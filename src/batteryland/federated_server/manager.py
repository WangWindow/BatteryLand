"""Own the local federated coordination server process.

The platform starts one ``python -m batteryland_federated.server`` process for
the whole application.  Its operator token exists only in this process's memory
and in the child environment; nothing about the server survives a platform
restart.  The process runs in its own session, so stopping it reaches the whole
group.

The process starter, HTTP probe, room lister, clock and sleeper are injected so
unit tests can exercise every state transition without launching a server.
"""

from __future__ import annotations

import logging
import os
import secrets
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Protocol
from urllib.parse import quote

import httpx

from batteryland.app.config import Settings
from batteryland.common.types import Record
from batteryland.storage.roots import StorageRoots
from batteryland_federated.protocol import Envelope, RoomResult, RoomStatus, RoomSummary

logger = logging.getLogger(__name__)

SERVER_COMMAND_MODULE = "batteryland_federated.server"
SERVER_TOKEN_ENV = "BATTERYLAND_SERVER_OPERATOR_TOKEN"
SERVER_LOG_FILENAME = "federated-server.log"
START_TIMEOUT_SECONDS = 20.0
START_POLL_SECONDS = 0.2
STOP_TIMEOUT_SECONDS = 10.0
LOG_TAIL_LINES = 40
LOG_TAIL_BYTES = 64 * 1024

ServerState = Literal["stopped", "starting", "running", "failed"]


class ProcessHandle(Protocol):
    """The small part of :class:`subprocess.Popen` this manager needs."""

    pid: int

    def poll(self) -> int | None: ...

    def wait(self, timeout: float | None = None) -> int: ...


type ProcessStarter = Callable[[Sequence[str], Path, Mapping[str, str]], ProcessHandle]
type HttpProbe = Callable[[str, str], bool]
type RoomLister = Callable[[str, str], Sequence["RoomSnapshot"]]
type RoomResultReader = Callable[[str, str, str], Record | None]
type GroupSignal = Callable[[int, int], None]


@dataclass(frozen=True)
class RoomSnapshot:
    """The compact room view the operator endpoint reports, without its envelope."""

    room_id: str
    name: str
    status: RoomStatus
    round: int
    rounds: int
    expected_clients: int
    joined: int
    best_round: int | None
    failure_reason: str | None
    failure_detail: str | None


@dataclass(frozen=True)
class ServerSnapshot:
    """One observation of the managed process and, while running, its rooms."""

    state: ServerState
    url: str | None
    error: str | None
    rooms: tuple[RoomSnapshot, ...]


def _default_probe(url: str, token: str) -> bool:
    """Return whether the operator endpoint accepts this token over HTTP."""
    try:
        with httpx.Client(trust_env=False, timeout=2.0) as client:
            response = client.get(
                f"{url}/api/v1/operator/rooms",
                headers={"Authorization": f"Bearer {token}"},
            )
        return response.status_code == 200
    except httpx.HTTPError:
        return False


def _default_rooms(url: str, token: str) -> list[RoomSnapshot]:
    """Read and validate the operator's room list with the shared wire models."""
    with httpx.Client(trust_env=False, timeout=2.0) as client:
        response = client.get(
            f"{url}/api/v1/operator/rooms",
            headers={"Authorization": f"Bearer {token}"},
        )
        response.raise_for_status()
    envelope = Envelope[list[RoomSummary]].model_validate(response.json())
    return [
        RoomSnapshot(
            room_id=summary.room_id,
            name=summary.name,
            status=summary.status,
            round=summary.round,
            rounds=summary.rounds,
            expected_clients=summary.expected_clients,
            joined=summary.joined,
            best_round=summary.best_round,
            failure_reason=summary.failure.reason if summary.failure is not None else None,
            failure_detail=summary.failure.detail if summary.failure is not None else None,
        )
        for summary in envelope.data
    ]


def _default_room_result(url: str, token: str, room_id: str) -> Record | None:
    """Read one room's result with the operator token; absence is not an error."""
    try:
        with httpx.Client(trust_env=False, timeout=2.0) as client:
            response = client.get(
                f"{url}/api/v1/operator/rooms/{quote(room_id, safe='')}/result",
                headers={"Authorization": f"Bearer {token}"},
            )
        if response.status_code == 404:
            return None
        response.raise_for_status()
        envelope = Envelope[RoomResult].model_validate(response.json())
    except httpx.HTTPError, ValueError:
        return None
    return envelope.data.model_dump(mode="json")


class FederatedServerProcess:
    """Start, stop and observe the platform's federated server subprocess."""

    def __init__(
        self,
        settings: Settings,
        *,
        starter: ProcessStarter | None = None,
        probe: HttpProbe | None = None,
        list_rooms: RoomLister | None = None,
        room_result: RoomResultReader | None = None,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
        group_signal: GroupSignal = os.killpg,
        environment: Callable[[], Mapping[str, str]] | None = None,
        log_path: Path | None = None,
    ) -> None:
        self.settings = settings
        self._roots = StorageRoots(settings.data_dir)
        self._url = f"http://{settings.federated_server_host}:{settings.federated_server_port}"
        self._log_path = log_path or settings.log_directory / SERVER_LOG_FILENAME
        self._command = [
            sys.executable,
            "-m",
            SERVER_COMMAND_MODULE,
            "--host",
            settings.federated_server_host,
            "--port",
            str(settings.federated_server_port),
            "--artifact-root",
            str(self._roots.federated_server),
        ]
        self._starter = starter or self._spawn
        self._probe = probe or _default_probe
        self._list_rooms = list_rooms or _default_rooms
        self._read_room_result = room_result or _default_room_result
        self._clock = clock
        self._sleep = sleep
        self._group_signal = group_signal
        self._environment = environment
        self._lock = threading.RLock()
        self._state: ServerState = "stopped"
        self._process: ProcessHandle | None = None
        self._token: str | None = None
        self._error: str | None = None

    def start(self) -> None:
        """Start the server and wait until its operator endpoint answers.

        A running or starting server is left untouched.  Every other state is
        replaced by a fresh process and a fresh operator token.
        """
        with self._lock:
            if self._state in {"running", "starting"}:
                return
            token = secrets.token_urlsafe(32)
            self._token = token
            self._state = "starting"
            self._error = None
            self._process = None
            try:
                self._roots.federated_server.mkdir(parents=True, exist_ok=True)
                self.settings.data_dir.mkdir(parents=True, exist_ok=True)
                process = self._starter(
                    self._command,
                    self.settings.data_dir,
                    self._child_environment(token),
                )
            except Exception as exc:
                self._state = "failed"
                self._error = f"无法启动联邦服务端：{exc}"
                self._token = None
                return
            self._process = process

        deadline = self._clock() + START_TIMEOUT_SECONDS
        while True:
            with self._lock:
                if self._state != "starting" or self._process is not process:
                    return
            if self._probe(self._url, token):
                with self._lock:
                    if self._state == "starting" and self._process is process:
                        self._state = "running"
                        return
                continue
            exit_code = process.poll()
            if exit_code is not None:
                with self._lock:
                    if self._state == "starting" and self._process is process:
                        self._state = "failed"
                        self._error = self._exit_error(exit_code)
                        self._token = None
                    return
            if self._clock() >= deadline:
                with self._lock:
                    if self._state == "starting" and self._process is process:
                        self._state = "failed"
                        self._error = self._timeout_error()
                        self._token = None
                        self._signal(process.pid, signal.SIGKILL)
                    return
            self._sleep(START_POLL_SECONDS)

    def stop(self) -> None:
        """Signal the server's process group, then kill it if it does not exit."""
        with self._lock:
            process = self._process
            self._process = None
            self._state = "stopped"
            self._error = None
            self._token = None
        if process is None:
            return
        self._signal(process.pid, signal.SIGTERM)
        try:
            if process.poll() is None:
                process.wait(timeout=STOP_TIMEOUT_SECONDS)
        except subprocess.TimeoutExpired:
            self._signal(process.pid, signal.SIGKILL)
            try:
                process.wait(timeout=STOP_TIMEOUT_SECONDS)
            except subprocess.TimeoutExpired:
                logger.warning(
                    "Federated server process %s did not exit after SIGKILL", process.pid
                )

    def status(self) -> ServerSnapshot:
        """Observe the process; a departed process becomes ``failed``."""
        with self._lock:
            state = self._state
            process = self._process
            token = self._token
            error = self._error
            url = None if state == "stopped" else self._url
        if state in {"running", "starting"} and process is not None:
            exit_code = process.poll()
            if exit_code is not None:
                with self._lock:
                    if self._process is process and self._state == state:
                        self._state = "failed"
                        self._error = self._exit_error(exit_code)
                        self._token = None
                        state = "failed"
                        error = self._error
        rooms: tuple[RoomSnapshot, ...] = ()
        if state == "running" and token is not None:
            try:
                rooms = tuple(self._list_rooms(self._url, token))
            except Exception:
                # A transient read failure must not turn a live server into a
                # failed one; the next status call tries again.
                logger.warning("Could not read federated server rooms", exc_info=True)
        return ServerSnapshot(state=state, url=url, error=error, rooms=rooms)

    def connection(self) -> tuple[str, str] | None:
        """Return the URL and operator token while the server is usable."""
        with self._lock:
            process = self._process
            token = self._token
            if (
                self._state != "running"
                or process is None
                or token is None
                or process.poll() is not None
            ):
                return None
            return self._url, token

    def room_result(self, room_id: str) -> Record | None:
        """Fetch one room's result while running; unavailable degrades to empty."""
        connection = self.connection()
        if connection is None:
            return None
        url, token = connection
        try:
            return self._read_room_result(url, token, room_id)
        except Exception:
            # A transient read failure must not turn a status request into an
            # error; the next request tries again.
            logger.warning("Could not read federated room %s result", room_id, exc_info=True)
            return None

    def _child_environment(self, token: str) -> dict[str, str]:
        environment = dict(self._environment() if self._environment is not None else os.environ)
        environment.pop(SERVER_TOKEN_ENV, None)
        environment[SERVER_TOKEN_ENV] = token
        # The console log is the only diagnostic for a failed start; keep it
        # unbuffered even when the parent's environment asks otherwise.
        environment["PYTHONUNBUFFERED"] = "1"
        return environment

    def _spawn(
        self,
        command: Sequence[str],
        cwd: Path,
        environment: Mapping[str, str],
    ) -> ProcessHandle:
        self._log_path.parent.mkdir(parents=True, exist_ok=True)
        with self._log_path.open("ab") as output:
            return subprocess.Popen(
                list(command),
                cwd=cwd,
                env=dict(environment),
                stdin=subprocess.DEVNULL,
                stdout=output,
                stderr=subprocess.STDOUT,
                start_new_session=True,
            )

    def _signal(self, pid: int, signum: int) -> None:
        try:
            self._group_signal(pid, signum)
        except ProcessLookupError:
            pass

    def _log_tail(self) -> str:
        try:
            with self._log_path.open("rb") as stream:
                stream.seek(0, os.SEEK_END)
                size = stream.tell()
                stream.seek(max(0, size - LOG_TAIL_BYTES))
                text = stream.read().decode("utf-8", errors="replace")
        except OSError:
            return ""
        return "\n".join(text.splitlines()[-LOG_TAIL_LINES:])

    def _exit_error(self, exit_code: int) -> str:
        message = f"联邦服务端进程已退出（退出码 {exit_code}）"
        tail = self._log_tail()
        return f"{message}\n{tail}" if tail else message

    def _timeout_error(self) -> str:
        message = f"联邦服务端在 {START_TIMEOUT_SECONDS:g} 秒内未就绪"
        tail = self._log_tail()
        return f"{message}\n{tail}" if tail else message

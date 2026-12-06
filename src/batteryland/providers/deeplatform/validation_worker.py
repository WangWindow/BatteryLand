"""Keep one warmed DeepPlatform validation interpreter per training runtime."""

from __future__ import annotations

import json
import logging
import subprocess
import threading
import time
from collections.abc import Callable
from pathlib import Path
from queue import Empty, Queue
from typing import Any

from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform.provider import operations

_EOF = object()
_COLD_TIMEOUT = 120.0
_REQUEST_TIMEOUT = 15.0
_IDLE_TIMEOUT = 600.0
_IDLE_POLL = 30.0
_LOGGER = logging.getLogger(__name__)


class _LineReader(threading.Thread):
    def __init__(self, stream: Any, queue: Queue[Any]) -> None:
        super().__init__(daemon=True, name="deeplatform-validation-reader")
        self.stream = stream
        self.queue = queue

    def run(self) -> None:
        try:
            for line in self.stream:
                self.queue.put(line)
        except OSError, ValueError:
            pass
        finally:
            self.queue.put(_EOF)


class ValidationWorker:
    """A single warm ``bridge.py --serve`` process with restart and idle policies."""

    def __init__(
        self,
        python: Path,
        script: Path,
        *,
        provider_root: Path,
        runtime_root: Path,
        provider_commit: str,
        environment: Callable[[], dict[str, str]],
        expected_runtime: Callable[[], dict[str, str]],
        cold_timeout: float = _COLD_TIMEOUT,
        request_timeout: float = _REQUEST_TIMEOUT,
        idle_timeout: float = _IDLE_TIMEOUT,
        idle_poll: float = _IDLE_POLL,
    ) -> None:
        self.python = python
        self.script = script
        self.provider_root = provider_root
        self.runtime_root = runtime_root
        self._provider_commit = provider_commit
        self._environment = environment
        self._expected_runtime = expected_runtime
        self._cold_timeout = cold_timeout
        self._request_timeout = request_timeout
        self._idle_timeout = idle_timeout
        self._idle_poll = idle_poll
        self._lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._process: subprocess.Popen[str] | None = None
        self._queue: Queue[Any] | None = None
        self._ready = False
        self._closed = False
        self._warming = False
        self._last_used = 0.0
        self._warm_started: float | None = None
        self._last_error: DomainError | None = None
        self.warm_seconds: float | None = None
        self._stop_event = threading.Event()
        self._monitor = threading.Thread(
            target=self._idle_loop, daemon=True, name="deeplatform-validation-idle"
        )
        self._monitor.start()

    @property
    def is_ready(self) -> bool:
        process = self._process
        return bool(self._ready and process is not None and process.poll() is None)

    @property
    def pid(self) -> int | None:
        process = self._process
        return process.pid if process is not None and process.poll() is None else None

    @property
    def last_error(self) -> DomainError | None:
        return self._last_error

    def start_background(self) -> None:
        with self._state_lock:
            if self._closed or self._warming:
                return
            self._warming = True
        threading.Thread(
            target=self._warm_safely, daemon=True, name="deeplatform-validation-warm"
        ).start()

    def _warm_safely(self) -> None:
        try:
            self.warm()
        except DomainError as exc:
            self._last_error = exc
            _LOGGER.info("Validation worker is unavailable: %s", exc.message)
        except Exception:
            _LOGGER.exception("Validation worker failed to warm")
        finally:
            with self._state_lock:
                self._warming = False

    def warm(self) -> None:
        with self._lock:
            self._ensure_started()

    def request(
        self,
        request: dict[str, Any],
        *,
        provider_commit: str | None = None,
        timeout: float | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            if self._closed:
                raise DomainError("provider_unavailable", "Validation worker is stopping")
            if provider_commit is not None and provider_commit != self._provider_commit:
                self._kill()
                self._provider_commit = provider_commit
            self._ensure_started()
            self._last_used = time.monotonic()
            return self._exchange(request, self._request_timeout if timeout is None else timeout)

    def restart(self) -> None:
        with self._lock:
            self._kill()
        self.start_background()

    def stop(self) -> None:
        with self._state_lock:
            if self._closed:
                return
            self._closed = True
        self._stop_event.set()
        process = self._process
        if process is not None:
            try:
                process.kill()
            except OSError:
                pass

    def _ensure_started(self) -> None:
        if self._closed:
            raise DomainError("provider_unavailable", "Validation worker is stopping")
        process = self._process
        if process is not None and process.poll() is None and self._ready:
            return
        self._kill()
        self._start()

    def _start(self) -> None:
        expected = self._expected_runtime()
        environment = self._environment()
        process: subprocess.Popen[str] | None = None
        try:
            self._warm_started = time.monotonic()
            try:
                process = subprocess.Popen(
                    [str(self.python), str(self.script), "--serve"],
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    text=True,
                    bufsize=1,
                    env=environment,
                )
            except OSError as exc:
                raise DomainError(
                    "provider_unavailable",
                    "Training environment is unavailable; install it or configure "
                    "BATTERYLAND_TRAINING_PYTHON",
                ) from exc
            if process.stdin is None or process.stdout is None:
                raise OSError("Validation worker pipes are unavailable")
            queue: Queue[Any] = Queue()
            _LineReader(process.stdout, queue).start()
            init = {
                "schema_version": 1,
                "operation": operations.READY,
                "provider_root": str(self.provider_root),
                "runtime_root": str(self.runtime_root),
                "provider_commit": self._provider_commit,
            }
            process.stdin.write(json.dumps(init, allow_nan=False) + "\n")
            process.stdin.flush()
            ready = self._read(queue, self._cold_timeout)
            if not isinstance(ready, dict) or ready.get("event") != "ready":
                raise DomainError(
                    "provider_unavailable", "Training validation worker is unavailable"
                )
            if ready.get("ok") is not True:
                error = ready.get("error") or {}
                raise DomainError(
                    error.get("symbol", "provider_unavailable"),
                    error.get("message", "Training validation worker is unavailable"),
                )
            if ready.get("runtime") != expected:
                raise DomainError(
                    "provider_unavailable",
                    "Worker environment does not match the selected environment",
                )
            if ready.get("provider_commit") != self._provider_commit:
                raise DomainError(
                    "provider_unavailable",
                    "Training provider revision or content has changed",
                )
            if self._closed:
                raise DomainError("provider_unavailable", "Validation worker is stopping")
        except BaseException:
            self._terminate(process)
            raise
        self._process = process
        self._queue = queue
        self._ready = True
        self._last_used = time.monotonic()
        self.warm_seconds = (
            None if self._warm_started is None else time.monotonic() - self._warm_started
        )
        self._last_error = None
        _LOGGER.info("Validation worker warmed in %.2f s (pid %s)", self.warm_seconds, process.pid)

    def _exchange(self, request: dict[str, Any], timeout: float) -> dict[str, Any]:
        process = self._process
        queue = self._queue
        if process is None or queue is None or process.poll() is not None:
            self._kill()
            raise DomainError("provider_unavailable", "Training validation worker stopped")
        try:
            assert process.stdin is not None
            process.stdin.write(json.dumps(request, ensure_ascii=False, allow_nan=False) + "\n")
            process.stdin.flush()
        except (OSError, ValueError) as exc:
            self._kill()
            raise DomainError(
                "provider_unavailable", "Training validation worker is unavailable"
            ) from exc
        try:
            response = self._read(queue, timeout)
        except BaseException:
            self._kill()
            raise
        if not isinstance(response, dict):
            self._kill()
            raise DomainError("provider_unavailable", "Training validation response is invalid")
        return response

    @staticmethod
    def _read(queue: Queue[Any], timeout: float) -> Any:
        try:
            value = queue.get(timeout=timeout)
        except Empty as exc:
            raise DomainError("provider_unavailable", "Training validation timed out") from exc
        if value is _EOF:
            raise DomainError("provider_unavailable", "Training validation worker stopped")
        try:
            return json.loads(value)
        except (TypeError, ValueError) as exc:
            raise DomainError(
                "provider_unavailable", "Training validation response is unavailable"
            ) from exc

    def _kill(self) -> None:
        process = self._process
        self._process = None
        self._queue = None
        self._ready = False
        self._terminate(process)

    @staticmethod
    def _terminate(process: subprocess.Popen[str] | None) -> None:
        if process is None:
            return
        try:
            if process.stdin is not None:
                process.stdin.close()
        except OSError, ValueError:
            pass
        try:
            process.kill()
        except OSError:
            pass
        try:
            process.wait(timeout=5)
        except OSError, subprocess.TimeoutExpired:
            pass

    def _idle_loop(self) -> None:
        while not self._stop_event.wait(self._idle_poll):
            if self._closed:
                return
            with self._lock:
                if self._closed:
                    return
                if (
                    self._process is not None
                    and self._process.poll() is None
                    and time.monotonic() - self._last_used >= self._idle_timeout
                ):
                    _LOGGER.info("Stopping idle validation worker")
                    self._kill()

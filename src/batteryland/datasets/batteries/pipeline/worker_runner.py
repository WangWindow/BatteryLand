"""Run one analysis worker subprocess per task with a process-group timeout."""

from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import IO
from uuid import uuid4

from batteryland.common.capabilities import require_process_groups, require_resource_limits
from batteryland.common.environment import scrub_environment
from batteryland.db.contracts import Record

OUTPUT_TAIL_BYTES = 16 * 1024
OUTPUT_TAIL_CHARS = 2000


class WorkerFailure(RuntimeError):
    """The worker subprocess failed or exceeded its hard timeout."""


def _drain(stream: IO[bytes] | None, output: bytearray) -> None:
    """Keep only the end of a worker's output so a chatty worker never blocks."""
    if stream is None:
        return
    try:
        while chunk := stream.read(16 * 1024):
            output.extend(chunk)
            if len(output) > OUTPUT_TAIL_BYTES:
                del output[:-OUTPUT_TAIL_BYTES]
    except OSError, ValueError:
        pass
    finally:
        stream.close()


def _output_tail(reader: threading.Thread, output: bytearray) -> str:
    """Return the end of the worker's output once its pipe has closed."""
    reader.join(timeout=2.0)
    if reader.is_alive():
        return ""
    return bytes(output).decode("utf-8", errors="replace")[-OUTPUT_TAIL_CHARS:]


class WorkerRunner:
    """Run one worker subprocess per task with a process-group timeout.

    ``run`` is safe to call from several threads: temp files are per call and all
    live processes are tracked so ``stop`` can terminate every process group. The
    worker's output is kept in memory and returned with a failure, so a task
    leaves no file behind.
    """

    def __init__(
        self,
        work_dir: Path,
        *,
        timeout_seconds: float,
        memory_limit_bytes: int,
        python: str | None = None,
    ) -> None:
        self.work_dir = work_dir
        self.work_dir.mkdir(parents=True, exist_ok=True)
        # Earlier releases left one log file per task behind.
        for stale in self.work_dir.glob("task-*.log"):
            stale.unlink(missing_ok=True)
        self.timeout_seconds = timeout_seconds
        self.memory_limit_bytes = memory_limit_bytes
        self.python = python or sys.executable
        self._lock = threading.Lock()
        self._processes: set[subprocess.Popen[bytes]] = set()
        self._stopping = threading.Event()

    def run(self, request: Record) -> Record:
        require_process_groups()
        require_resource_limits()
        identity = uuid4().hex
        request_path = self.work_dir / f"task-{identity}.json"
        result_path = request_path.with_suffix(".result.json")
        payload = dict(request) | {
            "result": str(result_path),
            "memory_limit": self.memory_limit_bytes,
        }
        request_path.write_text(json.dumps(payload, ensure_ascii=False), "utf-8")
        output = bytearray()
        # The worker runs project code in a child process: it must not inherit
        # federated credentials or a foreign PYTHONHOME from the backend.
        process = subprocess.Popen(
            [
                self.python,
                "-m",
                "batteryland.datasets.batteries.pipeline.worker",
                str(request_path),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
            env=scrub_environment(os.environ),
        )
        reader = threading.Thread(target=_drain, args=(process.stdout, output), daemon=True)
        reader.start()
        with self._lock:
            self._processes.add(process)
        if self._stopping.is_set():
            self._kill_group(process)
        try:
            process.wait(timeout=self.timeout_seconds)
        except subprocess.TimeoutExpired as exc:
            self._kill_group(process)
            tail = _output_tail(reader, output)
            request_path.unlink(missing_ok=True)
            result_path.unlink(missing_ok=True)
            raise WorkerFailure(
                f"Analysis worker exceeded {self.timeout_seconds:.0f} seconds"
                + (f"; {tail}" if tail else "")
            ) from exc
        finally:
            with self._lock:
                self._processes.discard(process)
        tail = _output_tail(reader, output)
        try:
            result = json.loads(result_path.read_text("utf-8"))
        except (OSError, ValueError) as exc:
            raise WorkerFailure(
                f"Worker produced no result: {exc}" + (f"; {tail}" if tail else "")
            ) from exc
        finally:
            request_path.unlink(missing_ok=True)
            result_path.unlink(missing_ok=True)
        if process.returncode != 0:
            error = result.get("error") if isinstance(result, dict) else None
            message = str(error or f"Worker exited with {process.returncode}")
            raise WorkerFailure(message + (f"; {tail}" if tail else ""))
        if not isinstance(result, dict):
            raise WorkerFailure("Worker result is not a JSON object")
        return result

    def stop(self) -> None:
        self._stopping.set()
        for _ in range(50):
            with self._lock:
                processes = list(self._processes)
            if not processes:
                return
            for process in processes:
                self._kill_group(process)
            time.sleep(0.01)

    @staticmethod
    def _kill_group(process: subprocess.Popen[bytes]) -> None:
        try:
            os.killpg(os.getpgid(process.pid), signal.SIGKILL)
        except ProcessLookupError, PermissionError:
            pass

"""Run DeepPlatform's embedding worker inside the training interpreter."""

from __future__ import annotations

import json
import subprocess
import tempfile
from collections.abc import Callable
from pathlib import Path

from batteryland.common.errors import DomainError
from batteryland.db.contracts import Record
from batteryland.experiments.training.runtime import TrainingRuntime


class DeeplatformFeatureRunner:
    """Own the worker process; the core decides which files need extraction."""

    def __init__(self, python: Path, worker_path: Path) -> None:
        self.runtime = TrainingRuntime(python)
        self.worker_path = worker_path

    def run(
        self,
        request: Record,
        progress: Callable[[int, int, str], None],
    ) -> Record:
        environment = self.runtime.environment(
            {"PYTHONUNBUFFERED": "1", "PYTHONDONTWRITEBYTECODE": "1"}
        )
        result: Record = {"built": 0, "failed": [], "total": len(request["files"])}
        with tempfile.TemporaryFile(mode="w+", encoding="utf-8") as errors:
            process = subprocess.Popen(
                [str(self.runtime.python), str(self.worker_path)],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=errors,
                text=True,
                encoding="utf-8",
                env=environment,
            )
            try:
                if process.stdin is None or process.stdout is None:
                    raise RuntimeError("模型特征提取进程无法通信")
                process.stdin.write(json.dumps(request))
                process.stdin.close()
                for line in process.stdout:
                    event = json.loads(line)
                    if "error" in event:
                        raise DomainError("integration_precondition_failed", event["error"])
                    result = {
                        "built": event["built"],
                        "failed": event["failed"],
                        "total": event["total"],
                    }
                    progress(event["done"], event["total"], event["current_file"])
                if process.wait() != 0:
                    errors.seek(0)
                    raise DomainError(
                        "integration_precondition_failed",
                        "模型特征提取失败：" + errors.read()[-2000:],
                    )
            finally:
                if process.poll() is None:
                    process.terminate()
                    process.wait()
        return result

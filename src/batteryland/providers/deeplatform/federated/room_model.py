"""Prepare and verify the room models the controller sends or archives.

The bridge runs in the training interpreter (the controller's own Python) and
owns the provider's model construction and atomic safetensors write.  Its
response is verified here against the file on disk before the room is created,
so a partial model can never be sent to the server.

The final weights come back from the server as untrusted bytes.  They are
decoded through the same client codec the server and clients use and checked
for finite parameters before the controller publishes them.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any, Protocol

from batteryland.common.environment import scrub_environment
from batteryland.providers.deeplatform.federated.room_contract import (
    RoomPreparationError,
    RoomRunError,
)
from batteryland.providers.deeplatform.provider import operations
from batteryland_federated.parameters import decode as decode_federated_parameters
from batteryland_federated.parameters import ensure_finite as ensure_finite_parameters


class ModelWriter(Protocol):
    """Write the room's initial safetensors model into ``target``."""

    def __call__(
        self,
        *,
        config: Mapping[str, Any],
        target: Path,
        source: Path | None,
    ) -> Mapping[str, Any]: ...


class BridgeModelWriter:
    """Write the initial model by invoking the bridge's room-model operation.

    The bridge runs in the training interpreter (this controller's own Python)
    and owns the provider's model construction and atomic safetensors write.
    Its response is verified here against the file on disk before the room is
    created, so a partial model can never be sent to the server.
    """

    def __init__(
        self,
        *,
        provider_root: Path,
        runtime_root: Path,
        bridge_path: Path | None = None,
        python: Path | str | None = None,
        environment: Mapping[str, str] | None = None,
        timeout: float = 300.0,
    ) -> None:
        self._provider_root = provider_root
        self._runtime_root = runtime_root
        self._bridge_path = bridge_path or Path(__file__).resolve().parents[1] / "bridge.py"
        self._python = str(python or sys.executable)
        # The bridge runs in the training interpreter: without an explicit
        # environment it gets the scrubbed ambient one, never raw credentials.
        self._environment = dict(
            scrub_environment(os.environ) if environment is None else environment
        )
        self._timeout = timeout

    def __call__(
        self,
        *,
        config: Mapping[str, Any],
        target: Path,
        source: Path | None,
    ) -> Mapping[str, Any]:
        request: dict[str, Any] = {
            "schema_version": 1,
            "operation": operations.WRITE_ROOM_MODEL,
            "provider_root": str(self._provider_root),
            "runtime_root": str(self._runtime_root),
            "config": dict(config),
            "target": str(target),
        }
        if source is not None:
            request["source"] = str(source)
        try:
            completed = subprocess.run(
                [self._python, str(self._bridge_path)],
                input=json.dumps(request, ensure_ascii=False, allow_nan=False),
                text=True,
                capture_output=True,
                timeout=self._timeout,
                env=self._environment,
                cwd=str(self._runtime_root),
            )
        except OSError, subprocess.SubprocessError, ValueError:
            raise RoomPreparationError("The initial federated model could not be written") from None
        if completed.returncode != 0:
            raise RoomPreparationError("The initial federated model could not be written") from None
        try:
            response = json.loads(completed.stdout)
        except TypeError, ValueError:
            raise RoomPreparationError(
                "The initial federated model response was not valid JSON"
            ) from None
        if not isinstance(response, dict) or response.get("ok") is not True:
            raise RoomPreparationError("The initial federated model could not be written") from None
        data = response.get("data")
        if not isinstance(data, dict):
            raise RoomPreparationError(
                "The initial federated model response is incomplete"
            ) from None
        checksum = data.get("sha256")
        size = data.get("size")
        if (
            not isinstance(checksum, str)
            or len(checksum) != 64
            or isinstance(size, bool)
            or not isinstance(size, int)
            or size < 0
        ):
            raise RoomPreparationError(
                "The initial federated model response is incomplete"
            ) from None
        verify_model_file(target, checksum, size)
        return {"sha256": checksum, "size": size}


def verify_model_file(target: Path, checksum: str, size: int) -> None:
    """Require the bridge's reported size and SHA-256 to match the file on disk."""
    if target.is_symlink() or not target.is_file():
        raise RoomPreparationError("The initial federated model file is unavailable")
    if target.stat().st_size != size:
        raise RoomPreparationError(
            "The initial federated model file size does not match the bridge response"
        )
    with target.open("rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if actual != checksum:
        raise RoomPreparationError(
            "The initial federated model checksum does not match the bridge response"
        )


def validate_room_weights(content: bytes) -> None:
    """Reject a non-safetensors or non-finite final model before archiving it.

    The server response is untrusted input.  Decode through the same client
    codec the server and clients use, then check every parameter is finite.
    Neither the decode exception nor any server bytes are exposed in the
    controller's failure evidence.
    """
    try:
        parameters = decode_federated_parameters(content)
        ensure_finite_parameters(parameters)
    except Exception:
        raise RoomRunError(
            "The federated room last weights are not a valid finite safetensors model"
        ) from None

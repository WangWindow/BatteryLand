"""Opt-in room-mode controller for a local federated experiment.

The controller is the one supervised process that owns a room run.  It
validates the prepared run directory, asks the training interpreter's bridge to
write the initial model, creates the server room, starts one local runner child
per client in the controller's own process group, polls the room and archives
the final server artefacts.

Only the controller sees the operator token: it is read from
``BATTERYLAND_FEDERATED_OPERATOR_TOKEN`` and is never placed in a child
environment, command line, log or JSON document.  The one-time join secret is
written to a private ``0600`` file inside each client's directory and removed as
soon as the operator reports that client joined, or on any failure or exit.

This module deliberately does not change the existing execution path.  The
platform integration lane is expected to spawn it explicitly with::

    python room_controller.py --experiment-dir RUN_DIR \
        --provider-root PROVIDER_CHECKOUT --runtime-root RUNTIME_DIR

and the two room-mode variables below.  The bridge exposes
``operations.WRITE_ROOM_MODEL`` and accepts ``config``, ``target`` and an
optional ``source`` state dict path.  The controller writes and verifies that
initial model before it creates the room.
"""

from __future__ import annotations

# ruff: noqa: E402
# The training interpreter may not have BatteryLand installed: runner.py adds
# the checkout's source root explicitly, and this controller must do the same
# before importing the backend modules it shares with the platform.
import sys
from pathlib import Path

_SOURCE_ROOT = Path(__file__).resolve().parents[4]
if (_SOURCE_ROOT / "batteryland").is_dir():
    sys.path.insert(0, str(_SOURCE_ROOT))

import argparse
import asyncio
import hashlib
import json
import math
import os
import signal
import subprocess
import time
import uuid
from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager
from dataclasses import dataclass
from typing import Any, Protocol, cast

import yaml

from batteryland.common.atomic import replace_bytes, replace_json
from batteryland.common.environment import scrub_environment
from batteryland.common.time import utc_now
from batteryland.providers.deeplatform.federated.config import (
    TASK_TYPE,
    FederatedConfig,
)
from batteryland.providers.deeplatform.federated.config import load as load_federated_config
from batteryland.providers.deeplatform.federated.connection import JOIN_SECRET_ENV
from batteryland.providers.deeplatform.federated.join_secret import (
    JoinSecretFile,
    create_join_secret_file,
)
from batteryland.providers.deeplatform.federated.operator import (
    AmbiguousCreateError,
    OperatorError,
    OperatorNotFoundError,
    RoomCreated,
    RoomProgress,
    RoomResult,
    RoomSpec,
    RoundResult,
    StrategySpec,
)
from batteryland.providers.deeplatform.provider import operations
from batteryland_federated.parameters import decode as decode_federated_parameters
from batteryland_federated.parameters import ensure_finite as ensure_finite_parameters

SERVER_URL_ENV = "BATTERYLAND_FEDERATED_SERVER_URL"
OPERATOR_TOKEN_ENV = "BATTERYLAND_FEDERATED_OPERATOR_TOKEN"
ROOM_SIDECAR_NAME = "federated-room.json"
ROOM_RESULT_NAME = "federated-room-result.json"
METRICS_NAME = "metrics.jsonl"
BEST_RESULT_NAME = "best_result.json"
FEDERATED_CLIENTS_NAME = "federated_clients.json"
STATUS_NAME = "status.json"
_CLIENT_SUMMARY_NAME = "federated-client.json"
LAST_WEIGHTS = Path("checkpoint") / "last" / "model.safetensors"
_JOINED_POLL_SECONDS = 0.05

# The bridge lane owns ``operations.WRITE_ROOM_MODEL``; the controller always
# sends that shared operation name and never falls back to an old local mode.


class RoomControllerError(Exception):
    """A room run failed before it could complete."""


class RoomPreparationError(RoomControllerError):
    """The prepared inputs cannot describe a room run."""


class RoomCreationError(RoomControllerError):
    """Room creation failed or its outcome is ambiguous and was not retried."""


class RoomRunError(RoomControllerError):
    """The room or one of its local clients failed after creation."""


class RoomInterrupted(RoomControllerError):
    """The controller received SIGINT or SIGTERM and must stop gracefully."""

    def __init__(self, signum: int) -> None:
        self.signum = signum
        super().__init__(f"Federated room run was interrupted by signal {signum}")


class ProcessHandle(Protocol):
    """The small part of :class:`subprocess.Popen` the controller needs."""

    pid: int

    def poll(self) -> int | None: ...

    def wait(self, timeout: float | None = None) -> int: ...

    def terminate(self) -> None: ...

    def kill(self) -> None: ...

    def send_signal(self, signum: int) -> None: ...


class ModelWriter(Protocol):
    """Write the room's initial safetensors model into ``target``."""

    def __call__(
        self,
        *,
        config: Mapping[str, Any],
        target: Path,
        source: Path | None,
    ) -> Mapping[str, Any]: ...


type OperatorFactory = Callable[[str, str], AbstractAsyncContextManager[Any]]
type ProcessFactory = Callable[[list[str], Path, dict[str, str]], ProcessHandle]
type Sleep = Callable[[float], Awaitable[None]]


@dataclass(frozen=True, slots=True)
class _Plan:
    """Validated inputs for one unique room attempt."""

    federated: FederatedConfig
    config: dict[str, Any]
    experiment_id: str
    execution_id: str
    room_name: str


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
        _verify_model_file(target, checksum, size)
        return {"sha256": checksum, "size": size}


class RoomController:
    """Validate, create, supervise and archive one opt-in federated room run."""

    def __init__(
        self,
        *,
        experiment_dir: Path,
        provider_root: Path,
        runtime_root: Path,
        server_url: str,
        operator_token: str,
        bridge_writer: ModelWriter | None = None,
        operator_factory: OperatorFactory | None = None,
        process_factory: ProcessFactory | None = None,
        sleep: Sleep | None = None,
        environment: Mapping[str, str] | None = None,
        runner_python: str | None = None,
        poll_seconds: float = 1.0,
        join_timeout_seconds: float = 120.0,
        round_timeout_seconds: float = 300.0,
        client_exit_timeout: float = 60.0,
    ) -> None:
        if not isinstance(server_url, str) or not server_url.strip():
            raise RoomPreparationError(f"{SERVER_URL_ENV} must contain the federated server URL")
        if not isinstance(operator_token, str) or not operator_token.strip():
            raise RoomPreparationError(f"{OPERATOR_TOKEN_ENV} must contain the operator token")
        if poll_seconds <= 0:
            raise ValueError("poll_seconds must be positive")
        if client_exit_timeout <= 0:
            raise ValueError("client_exit_timeout must be positive")
        self._experiment_dir = Path(experiment_dir).expanduser()
        self._provider_root = Path(provider_root).expanduser()
        self._runtime_root = Path(runtime_root).expanduser()
        self._server_url = server_url.strip()
        self._operator_token = operator_token
        self._environment = dict(environment if environment is not None else os.environ)
        self._runner_python = runner_python or sys.executable
        self._poll_seconds = poll_seconds
        self._join_timeout_seconds = join_timeout_seconds
        self._round_timeout_seconds = round_timeout_seconds
        self._client_exit_timeout = client_exit_timeout
        self._sleep: Sleep = sleep or asyncio.sleep
        self._operator_factory: OperatorFactory = operator_factory or _default_operator_factory
        self._process_factory: ProcessFactory = process_factory or _spawn_process
        self._bridge_writer: ModelWriter = bridge_writer or BridgeModelWriter(
            provider_root=self._provider_root,
            runtime_root=self._runtime_root,
            environment=self._scrubbed_environment(),
        )
        self._operator: Any | None = None
        self._plan: _Plan | None = None
        self._client_root: Path | None = None
        self._secrets: dict[str, JoinSecretFile] = {}
        self._processes: dict[str, ProcessHandle] = {}
        self._room_id: str | None = None
        self._room_name: str | None = None
        self._started_at: str | None = None
        self._next_round = 1
        self._signal_number: int | None = None
        self._signal_count = 0
        self._stop_requested = False
        self._force_stop = False

    def __repr__(self) -> str:
        return (
            f"{type(self).__name__}(server_url={self._server_url!r}, "
            f"experiment_dir={str(self._experiment_dir)!r})"
        )

    @property
    def client_root(self) -> Path | None:
        """The private sibling directory holding the per-client run directories."""
        return self._client_root

    @property
    def room_id(self) -> str | None:
        """The server room id once creation succeeded."""
        return self._room_id

    def request_stop(self, signum: int = signal.SIGINT) -> None:
        """Record a stop request; a second request escalates to SIGKILL."""
        self._signal_number = signum
        self._signal_count += 1
        self._stop_requested = True
        if self._signal_count > 1:
            self._force_stop = True

    def install_signal_handlers(self) -> None:
        """Install graceful SIGINT/SIGTERM handlers in the main thread."""
        signal.signal(signal.SIGINT, self._handle_signal)
        signal.signal(signal.SIGTERM, self._handle_signal)

    async def run(self) -> int:
        """Run one room attempt and return the process exit code."""
        self._started_at = utc_now()
        try:
            self._write_status("running")
            async with self._operator_factory(self._server_url, self._operator_token) as operator:
                self._operator = operator
                try:
                    await self._execute()
                except RoomInterrupted as exc:
                    await self._finish_failure(exc, "interrupted")
                    return 128 + exc.signum
                except Exception as exc:
                    await self._finish_failure(exc, "failed")
                    return 1
                else:
                    try:
                        self._write_status("completed")
                    except OSError:
                        self._write_failed_status_after_completion_error()
                        return 1
                    return 0
        except RoomInterrupted as exc:
            await self._finish_failure(exc, "interrupted")
            return 128 + exc.signum
        except Exception as exc:
            await self._finish_failure(exc, "failed")
            return 1
        finally:
            self._operator = None
            self._cleanup_secrets()
            self._terminate_and_reap_processes()

    # ---- orchestration ----

    async def _execute(self) -> None:
        self._check_interrupted()
        plan = self._prepare_plan()
        self._plan = plan
        self._client_root = self._create_client_directories(plan)
        initial_model = self._write_initial_model(plan)
        self._check_interrupted()
        try:
            created = await self._create_room(plan, initial_model)
        finally:
            initial_model.unlink(missing_ok=True)
        self._check_interrupted()
        self._create_join_secret_files(plan, created.join_secret)
        self._spawn_clients(plan)
        result = await self._monitor(plan)
        await self._wait_for_clients(plan)
        last_weights = await self._fetch_last_weights()
        self._check_interrupted()
        self._archive(plan, result, last_weights)
        self._check_interrupted()

    def _prepare_plan(self) -> _Plan:
        directory = self._experiment_dir
        if not directory.is_absolute():
            raise RoomPreparationError("The experiment directory must be absolute")
        if directory.is_symlink() or not directory.is_dir():
            raise RoomPreparationError("The experiment directory is unavailable")
        if self._provider_root.is_symlink() or not self._provider_root.is_dir():
            raise RoomPreparationError("The provider root is unavailable")
        if self._runtime_root.is_symlink() or not self._runtime_root.is_dir():
            raise RoomPreparationError("The runtime root is unavailable")
        config_path = directory / "config.yaml"
        federated_path = directory / "federated.json"
        for path, label in (
            (config_path, "config.yaml"),
            (federated_path, "federated.json"),
        ):
            if path.is_symlink() or not path.is_file():
                raise RoomPreparationError(f"The experiment {label} is unavailable")
        try:
            native = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        except OSError, yaml.YAMLError:
            raise RoomPreparationError("The experiment config.yaml cannot be read") from None
        if not isinstance(native, dict):
            raise RoomPreparationError("The experiment config.yaml must be an object")
        try:
            federated = load_federated_config(federated_path)
        except ValueError as exc:
            raise RoomPreparationError(f"The experiment federated.json is invalid: {exc}") from None
        self._validate_native_config(native, federated)

        mate = native.get("mate")
        raw_experiment = mate.get("experiment") if isinstance(mate, dict) else None
        experiment_id = (
            raw_experiment
            if isinstance(raw_experiment, str) and raw_experiment.strip()
            else directory.name
        )
        execution_id = self._environment.get("BATTERYLAND_EXECUTION_ID", "").strip() or "execution"
        room_name = f"{_label(experiment_id)}-{_label(execution_id)}-{uuid.uuid4().hex}"
        return _Plan(
            federated=federated,
            config=native,
            experiment_id=experiment_id.strip(),
            execution_id=execution_id,
            room_name=room_name,
        )

    @staticmethod
    def _validate_native_config(config: Mapping[str, Any], federated: FederatedConfig) -> None:
        task = config.get("task")
        declared = task.get("type") if isinstance(task, dict) else None
        if not isinstance(declared, str) or declared.casefold() != TASK_TYPE.casefold():
            raise RoomPreparationError(f"Room mode requires task.type = {TASK_TYPE!r}")
        params = task.get("params") if isinstance(task, dict) else None
        if not isinstance(params, dict):
            raise RoomPreparationError("Room mode requires task.params")
        strategy = params.get("strategy")
        if not isinstance(strategy, dict):
            raise RoomPreparationError("Room mode requires task.params.strategy")
        name = strategy.get("name")
        parameters = strategy.get("parameters", {})
        if not isinstance(name, str) or not name.strip() or not isinstance(parameters, dict):
            raise RoomPreparationError("task.params.strategy requires a name and parameter object")
        if name.casefold() != federated.strategy.name:
            raise RoomPreparationError("task.params.strategy.name differs from federated.json")
        if parameters != federated.strategy.parameters:
            raise RoomPreparationError(
                "task.params.strategy.parameters differs from federated.json"
            )
        rounds = params.get("rounds")
        if isinstance(rounds, bool) or not isinstance(rounds, int) or rounds <= 0:
            raise RoomPreparationError("task.params.rounds must be a positive integer")
        if rounds != federated.rounds:
            raise RoomPreparationError("task.params.rounds differs from federated.json")
        local_epochs = params.get("local_epochs")
        if isinstance(local_epochs, bool) or not isinstance(local_epochs, int) or local_epochs <= 0:
            raise RoomPreparationError("task.params.local_epochs must be a positive integer")
        if local_epochs != federated.local_epochs:
            raise RoomPreparationError("task.params.local_epochs differs from federated.json")
        names = [client.name for client in federated.clients]
        for name in names:
            if (
                not name.strip()
                or name != name.strip()
                or "\x00" in name
                or "/" in name
                or "\\" in name
                or name in {".", ".."}
                or not name.isprintable()
            ):
                raise RoomPreparationError(
                    "federated.json contains a client name that is not a plain label"
                )
        declared_names = params.get("clients")
        if declared_names is not None and declared_names != names:
            raise RoomPreparationError("task.params.clients differs from federated.json")

    def _create_client_directories(self, plan: _Plan) -> Path:
        config_bytes = (self._experiment_dir / "config.yaml").read_bytes()
        federated_bytes = (self._experiment_dir / "federated.json").read_bytes()
        root = self._experiment_dir.parent / (
            f".{self._experiment_dir.name}-clients-{uuid.uuid4().hex}"
        )
        try:
            root.mkdir(mode=0o700)
        except FileExistsError:
            raise RoomPreparationError(
                "A private client directory could not be allocated"
            ) from None
        except OSError:
            raise RoomPreparationError("A private client directory could not be created") from None
        try:
            os.chmod(root, 0o700)
            if root.is_symlink() or not root.is_dir():
                raise RoomPreparationError("The private client directory is unsafe")
            for index, _client in enumerate(plan.federated.clients, start=1):
                directory = root / f"client-{index:04d}"
                directory.mkdir(mode=0o700)
                os.chmod(directory, 0o700)
                if directory.is_symlink() or not directory.is_dir():
                    raise RoomPreparationError("A private client directory is unsafe")
                replace_bytes(directory / "config.yaml", config_bytes, mode=0o600, fsync=True)
                replace_bytes(
                    directory / "federated.json",
                    federated_bytes,
                    mode=0o600,
                    fsync=True,
                )
        except RoomControllerError:
            raise
        except OSError as exc:
            raise RoomPreparationError(
                "The private client directories could not be prepared"
            ) from exc
        return root

    def _write_initial_model(self, plan: _Plan) -> Path:
        if self._client_root is None:
            raise RoomPreparationError("The private client directory is unavailable")
        target = self._client_root / "initial-model.safetensors"
        source = plan.federated.initial_weights
        try:
            response = self._bridge_writer(config=plan.config, target=target, source=source)
        except RoomControllerError:
            raise
        except Exception:
            raise RoomPreparationError("The initial federated model could not be written") from None
        checksum = response.get("sha256") if isinstance(response, Mapping) else None
        size = response.get("size") if isinstance(response, Mapping) else None
        if (
            not isinstance(checksum, str)
            or len(checksum) != 64
            or isinstance(size, bool)
            or not isinstance(size, int)
            or size < 0
        ):
            raise RoomPreparationError("The initial federated model response is incomplete")
        _verify_model_file(target, checksum, size)
        return target

    async def _create_room(self, plan: _Plan, model: Path) -> RoomCreated:
        spec = RoomSpec(
            name=plan.room_name,
            rounds=plan.federated.rounds,
            local_epochs=plan.federated.local_epochs,
            expected_clients=len(plan.federated.clients),
            min_updates=len(plan.federated.clients),
            max_concurrent=1,
            join_timeout_seconds=self._join_timeout_seconds,
            round_timeout_seconds=self._round_timeout_seconds,
            poll_seconds=self._poll_seconds,
            strategy=StrategySpec(
                name=plan.federated.strategy.name,
                parameters=plan.federated.strategy.parameters,
            ),
            evaluation={},
        )
        if self._operator is None:
            raise RoomCreationError("The operator client is unavailable")
        try:
            with model.open("rb") as initial:
                created = await self._operator.create_room(spec, initial)
        except AmbiguousCreateError:
            await self._reconcile_ambiguous_create(plan.room_name)
            raise AssertionError("ambiguous room creation must fail closed") from None
        except OperatorError as exc:
            raise RoomCreationError(f"Room creation failed: {exc}") from None
        if not isinstance(created, RoomCreated):
            raise RoomCreationError("Room creation returned an invalid response")
        if not created.room_id.strip():
            raise RoomCreationError("Room creation did not return a room id")
        self._room_id = created.room_id
        self._room_name = plan.room_name
        self._write_sidecar(plan, created)
        if created.rounds != spec.rounds or created.expected_clients != spec.expected_clients:
            raise RoomCreationError("Room creation response does not match the requested room")
        if not isinstance(created.join_secret, str) or not created.join_secret.strip():
            raise RoomCreationError("Room creation did not return a join secret")
        return created

    async def _reconcile_ambiguous_create(self, room_name: str) -> None:
        """Inspect a room list after an ambiguous create without ever retrying."""
        if self._operator is None:
            raise RoomCreationError(
                "Room creation outcome is unknown and the room list is unavailable; not retrying"
            )
        try:
            rooms = await self._operator.list_rooms()
        except OperatorError:
            raise RoomCreationError(
                "Room creation outcome is unknown and the room list is unavailable; not retrying"
            ) from None
        matches = [room for room in rooms if room.name == room_name]
        if len(matches) == 1:
            match = matches[0]
            sidecar_error = False
            try:
                self._write_reconciliation_sidecar(match.room_id, match.name)
            except OSError:
                sidecar_error = True
            if match.status == "waiting" and match.joined == 0:
                final: RoomProgress | None = None
                try:
                    final = await self._operator.abort(match.room_id)
                except OperatorError:
                    final = None
                confirmed = (
                    final is not None
                    and final.room_id == match.room_id
                    and final.status == "failed"
                    and final.failure is not None
                    and final.failure.reason == "aborted"
                )
                if confirmed:
                    detail = (
                        "Room creation outcome was ambiguous; the matching waiting room was "
                        "confirmed aborted and the run will not retry"
                    )
                    if sidecar_error:
                        detail += "; its room id could not be recorded in federated-room.json"
                    raise RoomCreationError(detail) from None
                detail = (
                    "Room creation outcome was ambiguous; the matching waiting room could "
                    "not be confirmed aborted and the run will not retry"
                )
                if sidecar_error:
                    detail += "; its room id could not be recorded in federated-room.json"
                raise RoomCreationError(detail) from None
            detail = (
                "Room creation outcome is ambiguous; the unique matching room is not an "
                "empty waiting room, so it was not aborted and the run will not retry"
            )
            if sidecar_error:
                detail += "; its room id could not be recorded in federated-room.json"
            raise RoomCreationError(detail) from None
        if matches:
            raise RoomCreationError(
                "Room creation outcome is ambiguous; multiple exact-name rooms were found, "
                "so the run will not abort an arbitrary room or retry"
            ) from None
        raise RoomCreationError(
            "Room creation outcome is ambiguous; no exact-name room was found, so the "
            "run will not retry"
        ) from None

    def _write_reconciliation_sidecar(self, room_id: str, name: str) -> None:
        """Persist the only identifier a lost ambiguous-create response left us."""
        plan = self._plan
        record = {
            "room_id": room_id,
            "name": name,
            "status": "needs_reconciliation",
            "source": "ambiguous_create_room_list",
            "rounds": plan.federated.rounds if plan is not None else None,
            "expected_clients": (len(plan.federated.clients) if plan is not None else None),
            "created_at": utc_now(),
        }
        replace_json(
            self._experiment_dir / ROOM_SIDECAR_NAME,
            record,
            indent=2,
            mode=0o600,
            fsync=True,
        )

    def _write_sidecar(self, plan: _Plan, created: RoomCreated) -> None:
        record = {
            "room_id": created.room_id,
            "name": plan.room_name,
            "status": created.status,
            "rounds": plan.federated.rounds,
            "expected_clients": len(plan.federated.clients),
            "created_at": utc_now(),
        }
        replace_json(
            self._experiment_dir / ROOM_SIDECAR_NAME,
            record,
            indent=2,
            mode=0o600,
            fsync=True,
        )

    def _create_join_secret_files(self, plan: _Plan, join_secret: str) -> None:
        if self._client_root is None:
            raise RoomPreparationError("The private client directory is unavailable")
        try:
            for index, client in enumerate(plan.federated.clients, start=1):
                directory = self._client_root / f"client-{index:04d}"
                self._secrets[client.name] = create_join_secret_file(directory, join_secret)
        except Exception:
            self._cleanup_secrets()
            raise RoomPreparationError(
                "The per-client join secret files could not be created"
            ) from None

    def _spawn_clients(self, plan: _Plan) -> None:
        if self._client_root is None or self._room_id is None:
            raise RoomRunError("The room or client directory is unavailable")
        environment = self._scrubbed_environment()
        runner = Path(__file__).resolve().with_name("runner.py")
        for index, client in enumerate(plan.federated.clients, start=1):
            self._check_interrupted()
            directory = self._client_root / f"client-{index:04d}"
            secret = self._secrets.get(client.name)
            if secret is None or not secret.path.is_file():
                raise RoomRunError(f"The join secret for client {client.name!r} is unavailable")
            command = [
                self._runner_python,
                "-u",
                str(runner),
                "--experiment-dir",
                str(directory),
                "--provider-root",
                str(self._provider_root),
                "--runtime-root",
                str(self._runtime_root),
                "--server",
                self._server_url,
                "--room",
                self._room_id,
                "--client",
                client.name,
                "--join-secret-file",
                str(secret.path),
            ]
            try:
                process = self._process_factory(command, directory, dict(environment))
            except OSError:
                raise RoomRunError(f"Client {client.name!r} could not start") from None
            self._processes[client.name] = process

    def _scrubbed_environment(self) -> dict[str, str]:
        environment = dict(self._environment)
        environment.pop(OPERATOR_TOKEN_ENV, None)
        environment.pop(JOIN_SECRET_ENV, None)
        return environment

    # ---- room monitoring ----

    async def _monitor(self, plan: _Plan) -> RoomResult:
        if self._operator is None or self._room_id is None:
            raise RoomRunError("The room is unavailable")
        room_id = self._room_id
        result: RoomResult | None = None
        while True:
            self._check_interrupted()
            try:
                progress = await self._operator.progress(room_id)
            except OperatorNotFoundError:
                raise RoomRunError(
                    "The federated room disappeared (HTTP 404); no new room will be created"
                ) from None
            except OperatorError as exc:
                raise RoomRunError(f"The federated room progress is unavailable: {exc}") from None
            _require_room_identity(progress, room_id)
            self._release_joined_secrets(progress)
            if progress.status == "failed":
                result = await self._result_best_effort(room_id)
                if result is not None:
                    self._archive_room_result(result)
                raise RoomRunError(_failure_message("Federated room failed", progress.failure))
            try:
                result = await self._operator.result(room_id)
            except OperatorNotFoundError:
                raise RoomRunError(
                    "The federated room disappeared (HTTP 404); no new room will be created"
                ) from None
            except OperatorError as exc:
                raise RoomRunError(f"The federated room result is unavailable: {exc}") from None
            _require_room_identity(result, room_id)
            if result.status == "failed":
                self._archive_room_result(result)
                raise RoomRunError(_failure_message("Federated room failed", result.failure))
            self._emit_rounds(plan, result)
            if progress.status == "completed" and result.status == "completed":
                break
            if progress.status == "completed" and result.status != "completed":
                result = await self._result_best_effort(room_id)
                if result is None or result.status != "completed":
                    raise RoomRunError(
                        "The federated room reported completion without a completed result"
                    )
                self._emit_rounds(plan, result, final=True)
                break
            self._check_children()
            await self._sleep(self._poll_seconds)
        if result is None or result.status != "completed":
            raise RoomRunError("The federated room did not produce a completed result")
        self._emit_rounds(plan, result, final=True)
        return result

    async def _result_best_effort(self, room_id: str) -> RoomResult | None:
        if self._operator is None:
            return None
        try:
            return await self._operator.result(room_id)
        except OperatorError:
            return None

    def _release_joined_secrets(self, progress: RoomProgress) -> None:
        expected = self._plan.federated.clients if self._plan is not None else ()
        expected_names = {client.name for client in expected}
        joined_names = {item.name for item in progress.joined if item.name in expected_names}
        for name in joined_names:
            handle = self._secrets.pop(name, None)
            if handle is not None:
                handle.cleanup()

    def _check_children(self) -> None:
        for name, process in self._processes.items():
            code = process.poll()
            if code is None:
                continue
            if code == 0:
                raise RoomRunError(f"Client {name!r} exited before the federated room completed")
            raise RoomRunError(
                f"Client {name!r} exited with status {code} before the room completed"
            )

    def _emit_rounds(self, plan: _Plan, result: RoomResult, *, final: bool = False) -> None:
        if result.rounds != plan.federated.rounds:
            raise RoomRunError(
                "The federated room result round count differs from the prepared run"
            )
        by_round: dict[int, Any] = {}
        for record in result.round_results:
            number = record.round
            if number < 1 or number > plan.federated.rounds:
                raise RoomRunError("The federated room result contains a round outside the run")
            if number in by_round:
                raise RoomRunError("The federated room result contains a duplicate round")
            by_round[number] = record
        while self._next_round in by_round:
            record = by_round[self._next_round]
            # The room server does not expose local training loss.  Keep the
            # stage object but never invent a value for it.
            line = {
                "epoch": record.round,
                "train": {},
                "validation": dict(record.validation),
                "test": dict(record.test),
            }
            _append_jsonl(self._experiment_dir / METRICS_NAME, line)
            self._next_round += 1
        if final and result.completed_rounds != plan.federated.rounds:
            raise RoomRunError("The federated room did not complete every configured round")
        if final and self._next_round != plan.federated.rounds + 1:
            raise RoomRunError("The federated room result did not include every completed round")

    async def _wait_for_clients(self, plan: _Plan) -> None:
        pending = set(self._processes)
        deadline = time.monotonic() + self._client_exit_timeout
        while pending:
            self._check_interrupted()
            for name in list(pending):
                process = self._processes[name]
                code = process.poll()
                if code is None:
                    continue
                pending.remove(name)
                if code != 0:
                    raise RoomRunError(
                        f"Client {name!r} exited with status {code} after the room completed"
                    )
            if not pending:
                return
            if time.monotonic() >= deadline:
                raise RoomRunError("A federated client did not exit after the room completed")
            await asyncio.sleep(_JOINED_POLL_SECONDS)

    async def _fetch_last_weights(self) -> bytes:
        if self._operator is None or self._room_id is None:
            raise RoomRunError("The room is unavailable")
        try:
            content = await self._operator.last_weights(self._room_id)
        except OperatorNotFoundError:
            raise RoomRunError(
                "The federated room last weights disappeared (HTTP 404); no new room "
                "will be created"
            ) from None
        except OperatorError as exc:
            raise RoomRunError(f"The federated room last weights are unavailable: {exc}") from None
        if not isinstance(content, bytes) or not content:
            raise RoomRunError("The federated room last weights are empty")
        _validate_room_weights(content)
        return content

    def _client_round_detail(self, plan: _Plan, record: RoundResult) -> dict[str, Any]:
        """Build the root per-client last-round detail from private summaries.

        The room server stores each client's uploaded metrics for the last
        round but only the combined sample count.  The client-written
        ``federated-client.json`` is the only local proof of that client's
        samples and local metrics, so require it to agree with the server
        before exposing anything to the UI.
        """
        if self._client_root is None:
            raise RoomRunError("The private client directory is unavailable")
        expected = [client.name for client in plan.federated.clients]
        server_clients = list(record.clients)
        if (
            len(server_clients) != len(expected)
            or len(set(server_clients)) != len(server_clients)
            or set(server_clients) != set(expected)
        ):
            raise RoomRunError(
                "The federated room last round does not name exactly the prepared clients"
            )
        server_metrics = record.client_metrics
        if set(server_metrics) != set(expected):
            raise RoomRunError("The federated room last round is missing a client's local metrics")
        if (
            isinstance(record.samples, bool)
            or not isinstance(record.samples, int)
            or record.samples <= 0
        ):
            raise RoomRunError("The federated room last round has an invalid sample count")

        clients: list[dict[str, Any]] = []
        total_samples = 0
        for index, client in enumerate(plan.federated.clients, start=1):
            directory = self._client_root / f"client-{index:04d}"
            summary = _read_client_summary(
                directory / _CLIENT_SUMMARY_NAME,
                client=client.name,
                room_id=self._room_id or "",
                round_number=plan.federated.rounds,
            )
            samples, metrics = summary
            expected_metrics = server_metrics.get(client.name)
            if metrics != expected_metrics:
                raise RoomRunError(
                    f"Client {client.name!r} local metrics do not match the room's last round"
                )
            total_samples += samples
            clients.append(
                {
                    "name": client.name,
                    "samples": samples,
                    "train": dict(metrics),
                    "evaluation": {},
                }
            )
        if total_samples != record.samples:
            raise RoomRunError("The client sample counts do not match the room's last-round total")
        return {
            "selection_rule": "last_round",
            "best_round": None,
            "last_round": plan.federated.rounds,
            "rounds": {
                "best": None,
                "last": {
                    "round": plan.federated.rounds,
                    "clients": clients,
                },
            },
        }

    def _archive(self, plan: _Plan, result: RoomResult, last_weights: bytes) -> None:
        if result.status != "completed":
            raise RoomRunError("Only a completed room can produce the final result")
        if result.completed_rounds != plan.federated.rounds:
            raise RoomRunError("The federated room did not complete every configured round")
        if result.failure is not None:
            raise RoomRunError("A completed room result must not carry a failure")
        last_round = [
            record for record in result.round_results if record.round == plan.federated.rounds
        ]
        if len(last_round) != 1:
            raise RoomRunError("The federated room result has no unique last round")
        record = last_round[0]
        client_detail = self._client_round_detail(plan, record)

        target = self._experiment_dir / LAST_WEIGHTS
        parent = target.parent
        if parent.exists() and (parent.is_symlink() or not parent.is_dir()):
            raise RoomRunError("The last-checkpoint directory is unsafe")
        parent.mkdir(parents=True, exist_ok=True)
        if parent.is_symlink() or not parent.is_dir():
            raise RoomRunError("The last-checkpoint directory is unsafe")
        replace_bytes(target, last_weights, mode=0o600, fsync=True)

        best = {
            "selection_rule": "last_round",
            "epoch": plan.federated.rounds,
            "validation_best_round": None,
            "validation": dict(record.validation),
            "test": dict(record.test),
            "test_predictions": [],
        }
        replace_json(
            self._experiment_dir / BEST_RESULT_NAME,
            best,
            indent=2,
            mode=0o600,
            fsync=True,
        )
        self._archive_room_result(result)
        replace_json(
            self._experiment_dir / FEDERATED_CLIENTS_NAME,
            client_detail,
            indent=2,
            mode=0o600,
            fsync=True,
        )
        _fsync_if_present(self._experiment_dir / METRICS_NAME)

    def _archive_room_result(self, result: RoomResult) -> None:
        try:
            replace_json(
                self._experiment_dir / ROOM_RESULT_NAME,
                result.model_dump(mode="json"),
                indent=2,
                mode=0o600,
                fsync=True,
            )
        except OSError, ValueError:
            # The room result is evidence, not the platform result.  A failure
            # to write it must not turn a completed room into a success by
            # pretending the artefact exists.
            raise RoomRunError("The federated room result could not be archived") from None

    # ---- cleanup and status ----

    async def _finish_failure(self, error: BaseException, status: str) -> None:
        detail = f"{type(error).__name__}: {error}"
        await self._abort_best_effort()
        self._terminate_and_reap_processes()
        self._cleanup_secrets()
        self._remove_success_result()
        try:
            self._write_status(status, error=detail)
        except OSError:
            pass

    def _write_failed_status_after_completion_error(self) -> None:
        """Never leave a success result behind when the final status write fails."""
        self._remove_success_result()
        try:
            self._write_status(
                "failed",
                error="The completed status could not be written",
            )
        except OSError:
            pass

    def _remove_success_result(self) -> None:
        for name in (BEST_RESULT_NAME, FEDERATED_CLIENTS_NAME):
            try:
                (self._experiment_dir / name).unlink(missing_ok=True)
            except OSError:
                pass

    async def _abort_best_effort(self) -> None:
        if self._operator is None or self._room_id is None:
            return
        try:
            await self._operator.abort(self._room_id)
        except Exception:
            pass

    def _terminate_and_reap_processes(self) -> None:
        processes = list(self._processes.values())
        if not processes:
            return
        if self._force_stop:
            for process in processes:
                _kill(process)
        else:
            for process in processes:
                if process.poll() is None:
                    try:
                        process.terminate()
                    except OSError:
                        pass
            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline:
                if all(process.poll() is not None for process in processes):
                    break
                if self._force_stop:
                    break
                time.sleep(_JOINED_POLL_SECONDS)
            if self._force_stop or any(process.poll() is None for process in processes):
                for process in processes:
                    _kill(process)
        for process in processes:
            try:
                process.wait(timeout=2.0)
            except Exception:
                pass
        self._processes.clear()

    def _cleanup_secrets(self) -> None:
        for handle in list(self._secrets.values()):
            try:
                handle.cleanup()
            except OSError:
                pass
        self._secrets.clear()

    def _write_status(self, status: str, *, error: str | None = None) -> None:
        record: dict[str, Any] = {
            "pid": os.getpid(),
            "status": status,
            "started_at": self._started_at,
        }
        if self._room_id is not None:
            record["room_id"] = self._room_id
        if self._room_name is not None:
            record["room_name"] = self._room_name
        if status != "running":
            record["finished_at"] = utc_now()
        if error is not None:
            record["error"] = error
        replace_json(
            self._experiment_dir / STATUS_NAME,
            record,
            indent=2,
            mode=0o600,
            fsync=True,
        )

    def _check_interrupted(self) -> None:
        if self._stop_requested:
            raise RoomInterrupted(self._signal_number or signal.SIGINT)

    def _handle_signal(self, signum: int, _frame: object) -> None:
        self.request_stop(signum)


def _default_operator_factory(
    server_url: str, operator_token: str
) -> AbstractAsyncContextManager[Any]:
    from batteryland.providers.deeplatform.federated.operator import OperatorClient

    return OperatorClient(server_url, operator_token)


def _spawn_process(
    command: list[str], directory: Path, environment: dict[str, str]
) -> ProcessHandle:
    """Start one client runner without a new session so it shares our pgid."""
    with (directory / "console.log").open("ab") as output:
        process = subprocess.Popen(
            command,
            cwd=directory,
            env=environment,
            stdin=subprocess.DEVNULL,
            stdout=output,
            stderr=subprocess.STDOUT,
            start_new_session=False,
        )
    return cast(ProcessHandle, process)


def _verify_model_file(target: Path, checksum: str, size: int) -> None:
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


def _validate_room_weights(content: bytes) -> None:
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


def _read_client_summary(
    path: Path,
    *,
    client: str,
    room_id: str,
    round_number: int,
) -> tuple[int, dict[str, float]]:
    """Read one client's completed summary and return its last-round detail."""
    if path.is_symlink() or not path.is_file():
        raise RoomRunError(f"Client {client!r} did not write a completed federated-client.json")
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        raise RoomRunError(
            f"Client {client!r} did not write a completed federated-client.json"
        ) from None
    if (
        not isinstance(raw, dict)
        or raw.get("client") != client
        or raw.get("room") != room_id
        or raw.get("status") != "completed"
    ):
        raise RoomRunError(f"Client {client!r} did not write a completed federated-client.json")
    rounds = raw.get("rounds")
    if not isinstance(rounds, list):
        raise RoomRunError(f"Client {client!r} did not report a valid round history")
    matches: list[dict[str, Any]] = []
    for item in rounds:
        if not isinstance(item, dict):
            raise RoomRunError(f"Client {client!r} did not report a valid round history")
        number = item.get("round")
        if (
            isinstance(number, bool)
            or not isinstance(number, int)
            or number < 1
            or number > round_number
        ):
            raise RoomRunError(f"Client {client!r} did not report a valid round history")
        if number == round_number:
            matches.append(item)
    if len(matches) != 1:
        raise RoomRunError(f"Client {client!r} did not report exactly the last room round")
    samples = matches[0].get("samples")
    if isinstance(samples, bool) or not isinstance(samples, int) or samples <= 0:
        raise RoomRunError(
            f"Client {client!r} did not report a positive sample count for the last round"
        )
    metrics = _finite_metric_map(matches[0].get("metrics"), client)
    return samples, metrics


def _finite_metric_map(value: Any, client: str) -> dict[str, float]:
    if not isinstance(value, dict):
        raise RoomRunError(
            f"Client {client!r} did not report finite local metrics for the last round"
        )
    metrics: dict[str, float] = {}
    for name, measurement in value.items():
        if not isinstance(name, str) or not name:
            raise RoomRunError(
                f"Client {client!r} did not report finite local metrics for the last round"
            )
        if isinstance(measurement, bool) or not isinstance(measurement, (int, float)):
            raise RoomRunError(
                f"Client {client!r} did not report finite local metrics for the last round"
            )
        try:
            number = float(measurement)
        except OverflowError, ValueError:
            raise RoomRunError(
                f"Client {client!r} did not report finite local metrics for the last round"
            ) from None
        if not math.isfinite(number):
            raise RoomRunError(
                f"Client {client!r} did not report finite local metrics for the last round"
            )
        metrics[name] = number
    return metrics


def _append_jsonl(target: Path, record: Mapping[str, Any]) -> None:
    payload = (json.dumps(record, ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")
    flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND
    flags |= getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(target, flags, 0o600)
    try:
        remaining = memoryview(payload)
        while remaining:
            written = os.write(descriptor, remaining)
            if written <= 0:
                raise OSError("short write")
            remaining = remaining[written:]
    finally:
        os.close(descriptor)


def _kill(process: ProcessHandle) -> None:
    try:
        process.kill()
    except OSError:
        pass


def _fsync_if_present(path: Path) -> None:
    if path.is_symlink() or not path.is_file():
        return
    with path.open("rb") as stream:
        os.fsync(stream.fileno())


def _require_room_identity(value: RoomProgress | RoomResult, room_id: str) -> None:
    if value.room_id != room_id:
        raise RoomRunError("The federated room response identifies a different room")


def _failure_message(prefix: str, failure: Any) -> str:
    if failure is None:
        return prefix
    reason = getattr(failure, "reason", None)
    if isinstance(reason, str) and reason:
        return f"{prefix}: {reason}"
    return prefix


def _label(value: str) -> str:
    cleaned = "".join(
        character if character.isalnum() or character in {"-", "_", "."} else "-"
        for character in value.strip()
    )
    return cleaned[:64] or "room"


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run one opt-in federated room controller",
        allow_abbrev=False,
    )
    parser.add_argument("--experiment-dir", type=Path, required=True)
    parser.add_argument("--provider-root", type=Path, required=True)
    parser.add_argument("--runtime-root", type=Path, required=True)
    return parser


def _startup_failure(directory: Path, error: BaseException) -> None:
    if not directory.is_absolute() or directory.is_symlink() or not directory.is_dir():
        return
    try:
        replace_json(
            directory / STATUS_NAME,
            {
                "pid": os.getpid(),
                "status": "failed",
                "started_at": utc_now(),
                "finished_at": utc_now(),
                "error": f"{type(error).__name__}: {error}",
            },
            indent=2,
            mode=0o600,
            fsync=True,
        )
    except OSError:
        pass


def main(argv: Sequence[str] | None = None) -> int:
    arguments = _parser().parse_args(argv)
    directory = arguments.experiment_dir.expanduser()
    try:
        controller = RoomController(
            experiment_dir=directory,
            provider_root=arguments.provider_root.expanduser(),
            runtime_root=arguments.runtime_root.expanduser(),
            server_url=os.environ.get(SERVER_URL_ENV, ""),
            operator_token=os.environ.get(OPERATOR_TOKEN_ENV, ""),
        )
    except RoomControllerError as exc:
        _startup_failure(directory, exc)
        return 1
    controller.install_signal_handlers()
    return asyncio.run(controller.run())


__all__ = [
    "BEST_RESULT_NAME",
    "BridgeModelWriter",
    "FEDERATED_CLIENTS_NAME",
    "LAST_WEIGHTS",
    "METRICS_NAME",
    "OPERATOR_TOKEN_ENV",
    "ROOM_RESULT_NAME",
    "ROOM_SIDECAR_NAME",
    "RoomController",
    "RoomControllerError",
    "RoomCreationError",
    "RoomInterrupted",
    "RoomPreparationError",
    "RoomRunError",
    "SERVER_URL_ENV",
    "main",
]


if __name__ == "__main__":
    raise SystemExit(main())

"""Room-mode controller for a local federated experiment.

The controller is the one supervised process that owns a room run.  It
validates the prepared room directory, asks the training interpreter's bridge to
write the initial model, creates the server room, waits for the platform to make
a client directory available, starts one local runner child per joining client
in the controller's own process group, polls the room and archives the final
server artefacts.

Only the controller sees the operator token: it is read from
``BATTERYLAND_FEDERATED_OPERATOR_TOKEN`` and is never placed in a child
environment, command line, log or JSON document.  The one-time join secret is
written to a private ``0600`` file inside the joining client's directory and
removed as soon as the operator reports that client joined, or on any failure or
exit.

Preparation, initial/final model handling and result artefact generation live in
sibling modules and receive explicit inputs.  This module keeps the runtime
state, signals, secrets, failure cleanup and publication order, and remains the
CLI entry point.  The platform integration starts it explicitly with::

    python federated/room/room_controller.py --experiment-dir RUN_DIR \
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

_SOURCE_ROOT = Path(__file__).resolve().parents[5]
if (_SOURCE_ROOT / "batteryland").is_dir():
    sys.path.insert(0, str(_SOURCE_ROOT))

import argparse
import asyncio
import json
import os
import signal
import subprocess
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager
from typing import Any, Protocol, cast

from batteryland.common.atomic import replace_json
from batteryland.common.environment import (
    FEDERATED_OPERATOR_TOKEN_ENV as OPERATOR_TOKEN_ENV,
)
from batteryland.common.environment import (
    FEDERATED_SERVER_URL_ENV as SERVER_URL_ENV,
)
from batteryland.common.time import utc_now
from batteryland.providers.deeplatform.federated.connection import JOIN_SECRET_ENV
from batteryland.providers.deeplatform.federated.room.join_secret import (
    JoinSecretError,
    JoinSecretFile,
    create_join_secret_file,
)
from batteryland.providers.deeplatform.federated.room.operator import (
    AmbiguousCreateError,
    OperatorError,
    OperatorNotFoundError,
    RoomCreated,
    RoomProgress,
    RoomResult,
    RoomSpec,
    StrategySpec,
)
from batteryland.providers.deeplatform.federated.room.room_contract import (
    BEST_RESULT_NAME,
    CLIENT_SUMMARY_NAME,
    FEDERATED_CLIENTS_NAME,
    LAST_WEIGHTS,
    METRICS_NAME,
    ROOM_RESULT_NAME,
    ROOM_SIDECAR_NAME,
    STATUS_NAME,
    RoomControllerError,
    RoomCreationError,
    RoomInterrupted,
    RoomPlan,
    RoomPreparationError,
    RoomRunError,
)
from batteryland.providers.deeplatform.federated.room.room_model import (
    BridgeModelWriter,
    ModelWriter,
    validate_room_weights,
)
from batteryland.providers.deeplatform.federated.room.room_preparation import (
    discover_join_requests,
    prepare_plan,
    write_initial_model,
)
from batteryland.providers.deeplatform.federated.room.room_results import (
    archive_room_result,
    build_final_results,
    copy_client_scalers,
    emit_rounds,
    last_round_record,
    sync_metrics,
    write_best_result,
    write_federated_clients,
    write_last_weights,
)

_JOINED_POLL_SECONDS = 0.05
_DEFAULT_CLIENT_TIMEOUT_SECONDS = 3600.0


class ProcessHandle(Protocol):
    """The small part of :class:`subprocess.Popen` the controller needs."""

    pid: int

    def poll(self) -> int | None: ...

    def wait(self, timeout: float | None = None) -> int: ...

    def terminate(self) -> None: ...

    def kill(self) -> None: ...

    def send_signal(self, signum: int) -> None: ...


type OperatorFactory = Callable[[str, str], AbstractAsyncContextManager[Any]]
type ProcessFactory = Callable[[list[str], Path, dict[str, str]], ProcessHandle]
type Sleep = Callable[[float], Awaitable[None]]


class RoomController:
    """Validate, create, supervise and archive one federated room run."""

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
        join_timeout_seconds: float = _DEFAULT_CLIENT_TIMEOUT_SECONDS,
        round_timeout_seconds: float = _DEFAULT_CLIENT_TIMEOUT_SECONDS,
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
        self._plan: RoomPlan | None = None
        self._secrets: dict[str, JoinSecretFile] = {}
        self._processes: dict[str, ProcessHandle] = {}
        self._started: list[str] = []
        self._client_directories: dict[str, Path] = {}
        self._join_secret: str | None = None
        self._room_id: str | None = None
        self._room_name: str | None = None
        self._started_at: str | None = None
        self._next_round = 1
        self._joined = 0
        self._completed_rounds = 0
        self._phase = "creating"
        self._training_started = False
        self._last_status: dict[str, Any] | None = None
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
        self._phase = "creating"
        try:
            self._publish_status("running")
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
                        self._phase = "completed"
                        self._publish_status("completed", force=True)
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
        plan = prepare_plan(
            experiment_dir=self._experiment_dir,
            provider_root=self._provider_root,
            runtime_root=self._runtime_root,
            environment=self._environment,
        )
        self._plan = plan
        self._publish_status("running")
        initial_model = write_initial_model(
            experiment_dir=self._experiment_dir,
            plan=plan,
            bridge_writer=self._bridge_writer,
        )
        self._check_interrupted()
        try:
            await self._create_room(plan, initial_model)
        finally:
            initial_model.unlink(missing_ok=True)
        self._check_interrupted()
        result = await self._monitor(plan)
        await self._wait_for_clients()
        last_weights = await self._fetch_last_weights()
        self._check_interrupted()
        self._archive(plan, result, last_weights)
        self._check_interrupted()

    async def _create_room(self, plan: RoomPlan, model: Path) -> RoomCreated:
        spec = RoomSpec(
            name=plan.room_name,
            rounds=plan.plan.rounds,
            local_epochs=plan.plan.local_epochs,
            expected_clients=plan.plan.expected_clients,
            min_updates=plan.plan.expected_clients,
            max_concurrent=1,
            join_timeout_seconds=self._join_timeout_seconds,
            round_timeout_seconds=self._round_timeout_seconds,
            poll_seconds=self._poll_seconds,
            strategy=StrategySpec(
                name=plan.plan.strategy.name,
                parameters=plan.plan.strategy.parameters,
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
        self._join_secret = created.join_secret
        self._phase = "waiting"
        self._publish_status("running")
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
            "rounds": plan.plan.rounds if plan is not None else None,
            "expected_clients": plan.plan.expected_clients if plan is not None else None,
            "created_at": utc_now(),
        }
        replace_json(
            self._experiment_dir / ROOM_SIDECAR_NAME,
            record,
            indent=2,
            mode=0o600,
            fsync=True,
        )

    def _write_sidecar(self, plan: RoomPlan, created: RoomCreated) -> None:
        record = {
            "room_id": created.room_id,
            "name": plan.room_name,
            "status": created.status,
            "rounds": plan.plan.rounds,
            "expected_clients": plan.plan.expected_clients,
            "created_at": utc_now(),
        }
        replace_json(
            self._experiment_dir / ROOM_SIDECAR_NAME,
            record,
            indent=2,
            mode=0o600,
            fsync=True,
        )

    def _start_requested_clients(self) -> None:
        """Start one runner for every not-yet-started client join request."""
        if self._plan is None or self._operator is None or self._room_id is None:
            raise RoomRunError("The room or its plan is unavailable")
        if self._join_secret is None:
            raise RoomRunError("The room's join secret is unavailable")
        expected_clients = self._plan.plan.expected_clients
        for request in discover_join_requests(self._experiment_dir):
            if request.name in self._processes:
                continue
            if len(self._started) >= expected_clients:
                raise RoomRunError(
                    f"More join requests than the room's expected {expected_clients} clients"
                )
            if self._training_started:
                raise RoomRunError(f"Client {request.name!r} asked to join after training started")
            self._check_interrupted()
            try:
                secret = create_join_secret_file(request.directory, self._join_secret)
            except JoinSecretError:
                raise RoomRunError(
                    f"The join secret for client {request.name!r} could not be created"
                ) from None
            self._secrets[request.name] = secret
            environment = {**self._scrubbed_environment(), **request.environment}
            environment.pop(OPERATOR_TOKEN_ENV, None)
            environment.pop(JOIN_SECRET_ENV, None)
            runner = Path(__file__).resolve().parent.parent / "runner.py"
            command = [
                self._runner_python,
                "-u",
                str(runner),
                "--experiment-dir",
                str(request.directory),
                "--provider-root",
                str(self._provider_root),
                "--runtime-root",
                str(self._runtime_root),
                "--server",
                self._server_url,
                "--room",
                self._room_id,
                "--client",
                request.name,
                "--join-secret-file",
                str(secret.path),
            ]
            try:
                process = self._process_factory(command, request.directory, environment)
            except OSError:
                secret.cleanup()
                self._secrets.pop(request.name, None)
                raise RoomRunError(f"Client {request.name!r} could not start") from None
            self._processes[request.name] = process
            self._started.append(request.name)
            self._client_directories[request.name] = request.directory
            self._publish_status("running")

    def _scrubbed_environment(self) -> dict[str, str]:
        environment = dict(self._environment)
        environment.pop(OPERATOR_TOKEN_ENV, None)
        environment.pop(JOIN_SECRET_ENV, None)
        return environment

    # ---- room monitoring ----

    async def _monitor(self, plan: RoomPlan) -> RoomResult:
        if self._operator is None or self._room_id is None:
            raise RoomRunError("The room is unavailable")
        room_id = self._room_id
        result: RoomResult | None = None
        while True:
            self._check_interrupted()
            self._start_requested_clients()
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
            self._observe_progress(progress)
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
            self._completed_rounds = result.completed_rounds
            self._publish_status("running")
            self._emit_rounds(plan, result)
            if progress.status == "completed" and result.status == "completed":
                break
            if progress.status == "completed" and result.status != "completed":
                result = await self._result_best_effort(room_id)
                if result is None or result.status != "completed":
                    raise RoomRunError(
                        "The federated room reported completion without a completed result"
                    )
                self._completed_rounds = result.completed_rounds
                self._publish_status("running")
                self._emit_rounds(plan, result, final=True)
                break
            self._check_children(waiting=progress.status == "waiting")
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

    def _observe_progress(self, progress: RoomProgress) -> None:
        self._joined = len(progress.joined)
        if progress.status in {"training", "completed"}:
            self._training_started = True
            self._phase = "training"
        elif progress.status == "waiting":
            self._phase = "waiting"
        self._publish_status("running")

    def _release_joined_secrets(self, progress: RoomProgress) -> None:
        expected_names = set(self._started)
        joined_names = {item.name for item in progress.joined if item.name in expected_names}
        for name in joined_names:
            handle = self._secrets.pop(name, None)
            if handle is not None:
                handle.cleanup()

    def _check_children(self, *, waiting: bool) -> None:
        for name in list(self._started):
            process = self._processes.get(name)
            if process is None:
                continue
            code = process.poll()
            if code is None:
                continue
            if waiting:
                detail = _client_failure_detail(self._client_directories[name])
                message = f"Client {name!r} exited with status {code} before training started"
                if detail:
                    message = f"{message}: {detail}"
                raise RoomRunError(message)
            if code == 0:
                raise RoomRunError(f"Client {name!r} exited before the federated room completed")
            raise RoomRunError(
                f"Client {name!r} exited with status {code} before the room completed"
            )

    def _emit_rounds(self, plan: RoomPlan, result: RoomResult, *, final: bool = False) -> None:
        self._next_round = emit_rounds(
            experiment_dir=self._experiment_dir,
            rounds=plan.plan.rounds,
            result=result,
            next_round=self._next_round,
            final=final,
        )

    async def _wait_for_clients(self) -> None:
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
        validate_room_weights(content)
        return content

    def _archive(self, plan: RoomPlan, result: RoomResult, last_weights: bytes) -> None:
        record = last_round_record(plan, result)
        best, client_detail = build_final_results(
            client_directories=self._client_directories,
            client_names=self._started,
            plan=plan,
            record=record,
            room_id=self._room_id or "",
        )
        copy_client_scalers(
            experiment_dir=self._experiment_dir,
            client_directories=self._client_directories,
            client_names=self._started,
        )
        write_last_weights(self._experiment_dir, last_weights)
        write_best_result(self._experiment_dir, best)
        self._archive_room_result(result)
        write_federated_clients(self._experiment_dir, client_detail)
        sync_metrics(self._experiment_dir)

    def _archive_room_result(self, result: RoomResult) -> None:
        archive_room_result(self._experiment_dir, result)

    # ---- cleanup and status ----

    async def _finish_failure(self, error: BaseException, status: str) -> None:
        detail = f"{type(error).__name__}: {error}"
        self._phase = "interrupted" if status == "interrupted" else "failed"
        await self._abort_best_effort()
        self._terminate_and_reap_processes()
        self._cleanup_secrets()
        self._remove_success_result()
        try:
            self._publish_status(status, error=detail, force=True)
        except OSError:
            pass

    def _write_failed_status_after_completion_error(self) -> None:
        """Never leave a success result behind when the final status write fails."""
        self._remove_success_result()
        self._phase = "failed"
        try:
            self._publish_status(
                "failed",
                error="The completed status could not be written",
                force=True,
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

    def _publish_status(
        self,
        status: str,
        *,
        error: str | None = None,
        force: bool = False,
    ) -> None:
        plan = self._plan.plan if self._plan is not None else None
        record: dict[str, Any] = {
            "pid": os.getpid(),
            "status": status,
            "phase": self._phase,
            "started_at": self._started_at,
            "joined": self._joined,
            "expected_clients": plan.expected_clients if plan is not None else None,
            "rounds": plan.rounds if plan is not None else None,
            "completed_rounds": self._completed_rounds,
            "clients": list(self._started),
        }
        if self._room_id is not None:
            record["room_id"] = self._room_id
        if self._room_name is not None:
            record["room_name"] = self._room_name
        if status != "running":
            record["finished_at"] = utc_now()
        if error is not None:
            record["error"] = error
        if not force and record == self._last_status:
            return
        replace_json(
            self._experiment_dir / STATUS_NAME,
            record,
            indent=2,
            mode=0o600,
            fsync=True,
        )
        self._last_status = record

    def _check_interrupted(self) -> None:
        if self._stop_requested:
            raise RoomInterrupted(self._signal_number or signal.SIGINT)

    def _handle_signal(self, signum: int, _frame: object) -> None:
        self.request_stop(signum)


def _client_failure_detail(directory: Path) -> str | None:
    """Read the join refusal detail a waiting client left behind, if any."""
    path = directory / CLIENT_SUMMARY_NAME
    if path.is_symlink() or not path.is_file():
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return None
    if not isinstance(raw, dict):
        return None
    detail = raw.get("detail")
    if isinstance(detail, str) and detail.strip():
        return detail.strip()
    return None


def _default_operator_factory(
    server_url: str, operator_token: str
) -> AbstractAsyncContextManager[Any]:
    from batteryland.providers.deeplatform.federated.room.operator import OperatorClient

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


def _kill(process: ProcessHandle) -> None:
    try:
        process.kill()
    except OSError:
        pass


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


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run one federated room controller",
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
                "phase": "failed",
                "started_at": utc_now(),
                "finished_at": utc_now(),
                "joined": 0,
                "expected_clients": None,
                "rounds": None,
                "completed_rounds": 0,
                "clients": [],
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

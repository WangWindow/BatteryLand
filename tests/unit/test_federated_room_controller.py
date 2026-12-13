"""Room-controller tests with scripted operator, bridge and client processes.

The tests never start a server, a training interpreter or a GPU.  They build a
real prepared room directory and platform-style client directories, use the real
operator models, join-secret helper and preparation/result modules, and replace
only the network operator, the training bridge and the child-process launcher.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import signal
import stat
import subprocess
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import joblib
import numpy as np
import pytest
import yaml
from safetensors.numpy import save as save_safetensors
from sklearn.preprocessing import StandardScaler

from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.experiments.results.storage import LocalResultFiles
from batteryland.providers.deeplatform import operations
from batteryland.providers.deeplatform.federated.config import TASK_TYPE
from batteryland.providers.deeplatform.federated.connection import JOIN_SECRET_ENV
from batteryland.providers.deeplatform.federated.room import room_controller
from batteryland.providers.deeplatform.federated.room.join_secret import JOIN_SECRET_FILENAME
from batteryland.providers.deeplatform.federated.room.operator import (
    AmbiguousCreateError,
    FailureInfo,
    JoinedClient,
    OperatorError,
    OperatorNotFoundError,
    RoomCreated,
    RoomProgress,
    RoomResult,
    RoomSpec,
    RoomSummary,
    RoundResult,
)
from batteryland.providers.deeplatform.federated.room.room_controller import (
    BEST_RESULT_NAME,
    FEDERATED_CLIENTS_NAME,
    LAST_WEIGHTS,
    METRICS_NAME,
    OPERATOR_TOKEN_ENV,
    ROOM_RESULT_NAME,
    ROOM_SIDECAR_NAME,
    STATUS_NAME,
    BridgeModelWriter,
    RoomController,
    RoomPreparationError,
    RoomRunError,
)
from batteryland.providers.deeplatform.federated.room.room_preparation import (
    discover_join_requests,
)
from batteryland.providers.deeplatform.federated.room.room_results import emit_rounds

TOKEN = "operator-token-room-controller-not-for-files"
SECRET = "join-secret-room-controller-not-for-files"
SERVER = "http://federated.test"
ROOM_ID = "room-1"
INITIAL_MODEL = b"initial-safetensors-from-bridge"
CLIENT_SUMMARY_NAME = "federated-client.json"
CLIENT_SAMPLES = {"client-1": 4, "client-2": 6}
DEFAULT_METRICS = {
    "client-1": {"loss": 0.5, "val_mape": 0.2, "test_mape": 0.4},
    "client-2": {"loss": 0.4, "val_mape": 0.4, "test_mape": 0.6},
}
DEFAULT_FINAL = {
    "client-1": {"val_mape": 0.1, "test_mape": 0.2},
    "client-2": {"val_mape": 0.3, "test_mape": 0.4},
}
LAST_MODEL = save_safetensors({"weight": np.array([1.0, -2.0], dtype=np.float32)})
NONFINITE_LAST_MODEL = save_safetensors({"weight": np.array([float("nan")], dtype=np.float32)})

type RoomStatus = Literal["waiting", "training", "completed", "failed"]
type FailureReason = Literal["join_timeout", "too_few_updates", "aborted", "error"]


# ---- prepared inputs ----


@dataclass(frozen=True, slots=True)
class Inputs:
    run: Path
    provider: Path
    runtime: Path
    client_root: Path
    config_bytes: bytes
    plan_bytes: bytes


def make_inputs(tmp_path: Path, *, expected_clients: int = 2, rounds: int = 2) -> Inputs:
    run = tmp_path / "run"
    run.mkdir()
    provider = tmp_path / "provider"
    runtime = tmp_path / "runtime"
    provider.mkdir()
    runtime.mkdir()
    client_root = tmp_path / "federated-clients"
    client_root.mkdir(mode=0o700)
    native = {
        "mate": {"experiment": "federated-room", "seed": 7, "device": "cpu"},
        "task": {"type": TASK_TYPE},
        "datafactory": {"type": "BatteryLifeDatasetFactory", "params": {}},
    }
    config_bytes = yaml.safe_dump(native, sort_keys=False).encode()
    (run / "config.yaml").write_bytes(config_bytes)
    plan = {
        "version": 1,
        "strategy": {"name": "fedavg", "parameters": {}},
        "rounds": rounds,
        "local_epochs": 1,
        "expected_clients": expected_clients,
        "initial_weights": None,
    }
    plan_bytes = json.dumps(plan, indent=2).encode() + b"\n"
    (run / "federated.json").write_bytes(plan_bytes)
    return Inputs(run, provider, runtime, client_root, config_bytes, plan_bytes)


def prepare_client(
    inputs: Inputs,
    name: str,
    *,
    join: bool = True,
    environment: dict[str, str] | None = None,
    split: dict[str, object] | None = None,
    contract_name: str | None = None,
) -> Path:
    directory = inputs.client_root / name
    directory.mkdir(mode=0o700)
    (directory / "config.yaml").write_bytes(inputs.config_bytes)
    split_path = directory / "split.json"
    split_path.write_text(
        json.dumps(
            split
            if split is not None
            else {
                "dataset": "demo",
                "train": [f"{name}.pkl"],
                "val": [f"{name}-val.pkl"],
                "test": [f"{name}-test.pkl"],
            }
        ),
        encoding="utf-8",
    )
    (directory / "federated.json").write_text(
        json.dumps(
            {
                "version": 1,
                "client": {
                    "name": contract_name or name,
                    "split_file": str(split_path),
                },
            }
        ),
        encoding="utf-8",
    )
    if join:
        write_join_request(inputs, directory, environment=environment)
    return directory


def write_client_scalers(directory: Path, *, mean: float) -> None:
    checkpoint = directory / "checkpoint"
    checkpoint.mkdir(exist_ok=True)
    label_scaler = StandardScaler().fit(np.array([[mean - 1.0], [mean + 1.0]]))
    life_class_scaler = StandardScaler().fit(np.array([[1.0], [3.0]]))
    joblib.dump(label_scaler, checkpoint / "label_scaler")
    joblib.dump(life_class_scaler, checkpoint / "life_class_scaler")


def write_join_request(
    inputs: Inputs,
    directory: Path,
    *,
    name: str | None = None,
    environment: dict[str, str] | None = None,
    room: Path | None = None,
) -> None:
    (directory / "federated-join.json").write_text(
        json.dumps(
            {
                "name": name or directory.name,
                "room": str(room or inputs.run),
                "dataset": {"id": "dataset-1", "version": 1, "name": "demo"},
                "environment": environment
                if environment is not None
                else {"BATTERYLAND_DATA_ROOT": f"/data/{directory.name}"},
            }
        ),
        encoding="utf-8",
    )


def rewrite_native(inputs: Inputs, mutate: Callable[[dict[str, Any]], None]) -> None:
    config = yaml.safe_load((inputs.run / "config.yaml").read_text(encoding="utf-8"))
    mutate(config)
    (inputs.run / "config.yaml").write_text(
        yaml.safe_dump(config, sort_keys=False), encoding="utf-8"
    )


def rewrite_plan(inputs: Inputs, mutate: Callable[[dict[str, Any]], None]) -> None:
    plan = json.loads((inputs.run / "federated.json").read_text(encoding="utf-8"))
    mutate(plan)
    (inputs.run / "federated.json").write_text(json.dumps(plan), encoding="utf-8")


def write_client_summary(
    directory: Path,
    name: str,
    *,
    samples: int | None = None,
    metrics: dict[str, float] | None = None,
    final: dict[str, float] | None | Literal["default"] = "default",
    status: str = "completed",
    room: str = ROOM_ID,
    round_number: int = 2,
    detail: str = "",
    rounds: list[dict[str, Any]] | None = None,
) -> None:
    sample_count = CLIENT_SAMPLES.get(name, 4) if samples is None else samples
    last_metrics = dict(DEFAULT_METRICS.get(name, {"loss": 0.5})) if metrics is None else metrics
    if final == "default":
        final_metrics = DEFAULT_FINAL.get(name)
    else:
        final_metrics = final
    document = {
        "client": name,
        "room": room,
        "status": status,
        "best_round": round_number,
        "rounds_trained": round_number,
        "failure": None,
        "detail": detail,
        "rounds": rounds
        if rounds is not None
        else [
            {
                "round": number,
                "samples": sample_count,
                "metrics": last_metrics if number == round_number else {"loss": 0.75},
                "seconds": 0.1,
            }
            for number in range(1, round_number + 1)
        ],
        "final": None
        if final_metrics is None
        else {"round": round_number, "metrics": final_metrics},
    }
    (directory / CLIENT_SUMMARY_NAME).write_text(
        json.dumps(document, ensure_ascii=False), encoding="utf-8"
    )


# ---- fakes ----


@dataclass(slots=True)
class Step:
    progress: RoomProgress
    result: RoomResult


class FakeState:
    def __init__(self) -> None:
        self.terminal = False
        self.failed: dict[str, int] = {}
        self.premature_zero: set[str] = set()
        self.exited: set[str] = set()

    def mark_exited(self, name: str) -> None:
        self.exited.add(name)


class FakeProcess:
    def __init__(self, name: str, state: FakeState, pid: int) -> None:
        self.name = name
        self.state = state
        self.pid = pid
        self.terminated = False
        self.killed = False

    def poll(self) -> int | None:
        if self.name in self.state.failed:
            code = self.state.failed[self.name]
        elif self.name in self.state.premature_zero:
            code = 0
        elif self.killed:
            code = -signal.SIGKILL
        elif self.terminated:
            code = -signal.SIGTERM
        elif self.state.terminal:
            code = 0
        else:
            return None
        self.state.mark_exited(self.name)
        return code

    def wait(self, timeout: float | None = None) -> int:
        code = self.poll()
        if code is None:
            raise subprocess.TimeoutExpired(str(self.pid), timeout or 0)
        return code

    def terminate(self) -> None:
        self.terminated = True

    def kill(self) -> None:
        self.killed = True

    def send_signal(self, signum: int) -> None:
        if signum == signal.SIGKILL:
            self.killed = True
        else:
            self.terminated = True


class FakeBridge:
    def __init__(self, events: list[str], failure: Exception | None = None) -> None:
        self.events = events
        self.failure = failure
        self.calls: list[dict[str, Any]] = []

    def __call__(
        self, *, config: Mapping[str, Any], target: Path, source: Path | None
    ) -> dict[str, Any]:
        self.calls.append({"config": config, "target": target, "source": source})
        self.events.append("bridge")
        if self.failure is not None:
            raise self.failure
        target.write_bytes(INITIAL_MODEL)
        return {
            "sha256": hashlib.sha256(INITIAL_MODEL).hexdigest(),
            "size": len(INITIAL_MODEL),
        }


class FakeOperator:
    def __init__(
        self,
        state: FakeState,
        *,
        events: list[str],
        steps: list[Step] | None = None,
        create_error: Exception | None = None,
        progress_error: Exception | None = None,
        list_error: Exception | None = None,
        rooms: Any = None,
        abort_error: Exception | None = None,
        abort_result: RoomProgress | None = None,
        created: RoomCreated | None = None,
        last_weights_bytes: bytes | None = None,
        last_weights_error: Exception | None = None,
        expected_exited: set[str] | None = None,
    ) -> None:
        self.state = state
        self.events = events
        self.steps = steps or []
        self.create_error = create_error
        self.progress_error = progress_error
        self.list_error = list_error
        self.rooms = rooms
        self.abort_error = abort_error
        self.abort_result = abort_result
        self.created = created
        self.last_weights_bytes = LAST_MODEL if last_weights_bytes is None else last_weights_bytes
        self.last_weights_error = last_weights_error
        self.expected_exited = expected_exited or {"client-1", "client-2"}
        self.index = 0
        self.create_calls: list[tuple[RoomSpec, bytes]] = []
        self.progress_calls = 0
        self.result_calls = 0
        self.list_calls = 0
        self.abort_calls: list[str] = []
        self.last_weights_calls = 0
        self.closed = False

    async def __aenter__(self) -> FakeOperator:
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        self.closed = True

    async def create_room(self, spec: RoomSpec, model: Any) -> RoomCreated:
        payload = model.read() if hasattr(model, "read") else model
        self.create_calls.append((spec, payload))
        self.events.append("create")
        if self.create_error is not None:
            raise self.create_error
        if self.created is not None:
            return self.created
        return RoomCreated(
            room_id=ROOM_ID,
            join_secret=SECRET,
            status="waiting",
            rounds=spec.rounds,
            expected_clients=spec.expected_clients,
        )

    async def progress(self, room_id: str) -> RoomProgress:
        self.progress_calls += 1
        if self.progress_error is not None:
            raise self.progress_error
        if self.index >= len(self.steps):
            raise AssertionError("unexpected progress poll")
        step = self.steps[self.index]
        if step.progress.status in {"completed", "failed"}:
            self.state.terminal = True
        return step.progress

    async def result(self, room_id: str) -> RoomResult:
        self.result_calls += 1
        if self.index >= len(self.steps):
            raise AssertionError("unexpected result poll")
        step = self.steps[self.index]
        self.index += 1
        return step.result

    async def last_weights(self, room_id: str) -> bytes:
        self.last_weights_calls += 1
        if self.state.exited != self.expected_exited:
            raise AssertionError(f"last weights fetched before clients exited: {self.state.exited}")
        if self.last_weights_error is not None:
            raise self.last_weights_error
        return self.last_weights_bytes

    async def abort(self, room_id: str) -> RoomProgress:
        self.abort_calls.append(room_id)
        if self.abort_error is not None:
            raise self.abort_error
        if self.abort_result is not None:
            return self.abort_result
        return make_progress(
            status="failed",
            failure=FailureInfo(reason="aborted", detail=""),
            room_id=room_id,
        )

    async def list_rooms(self) -> list[RoomSummary]:
        self.list_calls += 1
        if self.list_error is not None:
            raise self.list_error
        return list(self.rooms() if callable(self.rooms) else self.rooms or [])


def make_progress(
    *,
    status: RoomStatus = "waiting",
    round_number: int = 0,
    joined: tuple[str, ...] = (),
    failure: FailureInfo | None = None,
    room_id: str = ROOM_ID,
    rounds: int = 2,
    expected_clients: int = 2,
) -> RoomProgress:
    return RoomProgress(
        room_id=room_id,
        name="federated-room",
        status=status,
        round=round_number,
        rounds=rounds,
        expected_clients=expected_clients,
        min_updates=expected_clients,
        max_concurrent=1,
        joined=[JoinedClient(client_id=f"id-{name}", name=name) for name in joined],
        uploads=0,
        permits=0,
        rejections=[],
        best_round=None,
        failure=failure,
        join_seconds_remaining=10.0,
        round_seconds_remaining=10.0,
    )


def make_round(
    number: int,
    *,
    clients: tuple[str, ...] = ("client-1", "client-2"),
    metrics: dict[str, dict[str, float]] | None = None,
) -> RoundResult:
    values = (
        metrics
        if metrics is not None
        else {name: dict(DEFAULT_METRICS.get(name, {"loss": 0.5})) for name in clients}
    )
    return RoundResult(
        round=number,
        clients=list(clients),
        samples=sum(CLIENT_SAMPLES.get(name, 4) for name in clients),
        client_metrics=values,
        validation={"mape": 0.1 * number},
        test={"mape": 0.2 * number},
    )


def make_result(
    *,
    status: RoomStatus = "training",
    completed: int = 0,
    records: list[RoundResult] | None = None,
    failure: FailureInfo | None = None,
    rounds: int = 2,
) -> RoomResult:
    return RoomResult(
        room_id=ROOM_ID,
        name="federated-room",
        status=status,
        strategy="fedavg",
        rounds=rounds,
        completed_rounds=completed,
        best_round=None,
        failure=failure,
        round_results=records or [],
    )


def happy_steps(
    rounds: int = 2,
    *,
    clients: tuple[str, ...] = ("client-1", "client-2"),
    metrics_by_round: dict[int, dict[str, dict[str, float]]] | None = None,
) -> list[Step]:
    steps = [
        Step(
            make_progress(rounds=rounds),
            make_result(rounds=rounds),
        ),
        Step(
            make_progress(joined=clients, rounds=rounds),
            make_result(rounds=rounds),
        ),
    ]
    records: list[RoundResult] = []
    for number in range(1, rounds + 1):
        metrics = (metrics_by_round or {}).get(number)
        records.append(make_round(number, clients=clients, metrics=metrics))
        status: RoomStatus = "completed" if number == rounds else "training"
        steps.append(
            Step(
                make_progress(
                    status=status,
                    round_number=number,
                    joined=clients,
                    rounds=rounds,
                ),
                make_result(
                    status=status,
                    completed=number,
                    records=list(records),
                    rounds=rounds,
                ),
            )
        )
    return steps


def make_controller(
    inputs: Inputs,
    *,
    state: FakeState | None = None,
    steps: list[Step] | None = None,
    bridge: FakeBridge | None = None,
    process_factory: Any = None,
    sleep: Any = None,
    summary_writer: Callable[[Path, str], None] | None = None,
    write_summaries: bool = True,
    expected_exited: set[str] | None = None,
    **operator_options: Any,
) -> tuple[RoomController, FakeOperator, FakeBridge, list[dict[str, Any]], list]:
    state = state or FakeState()
    events: list[str] = []
    bridge = bridge or FakeBridge(events)
    operator = FakeOperator(
        state,
        events=bridge.events,
        steps=steps if steps is not None else happy_steps(),
        expected_exited=expected_exited,
        **operator_options,
    )
    spawns: list[dict[str, Any]] = []
    commands: list[list[str]] = []

    def default_process_factory(
        command: list[str], directory: Path, environment: dict[str, str]
    ) -> FakeProcess:
        name = command[command.index("--client") + 1]
        if summary_writer is not None:
            summary_writer(directory, name)
        elif write_summaries:
            write_client_summary(directory, name)
        secret_path = Path(command[command.index("--join-secret-file") + 1])
        spawns.append(
            {
                "name": name,
                "directory": directory,
                "environment": environment,
                "command": command,
                "secret_path": secret_path,
                "secret_mode": stat.S_IMODE(secret_path.stat().st_mode),
                "secret": secret_path.read_text(encoding="utf-8"),
            }
        )
        commands.append(command)
        process = FakeProcess(name, state, pid=100 + len(commands))
        return process

    controller = RoomController(
        experiment_dir=inputs.run,
        provider_root=inputs.provider,
        runtime_root=inputs.runtime,
        server_url=SERVER,
        operator_token=TOKEN,
        bridge_writer=bridge,
        operator_factory=lambda server, token: operator,
        process_factory=process_factory or default_process_factory,
        sleep=sleep or _no_sleep,
        environment={
            OPERATOR_TOKEN_ENV: TOKEN,
            JOIN_SECRET_ENV: "ambient-join-secret",
            "BATTERYLAND_EXECUTION_ID": "execution-1",
            "KEEP_ME": "yes",
        },
        poll_seconds=0.5,
        client_exit_timeout=2.0,
    )
    return controller, operator, bridge, spawns, commands


async def _no_sleep(_delay: float) -> None:
    await asyncio.sleep(0)


def run_controller(controller: RoomController) -> int:
    return asyncio.run(controller.run())


def status_document(inputs: Inputs) -> dict[str, Any]:
    return json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))


def metrics_rows(inputs: Inputs) -> list[dict[str, Any]]:
    return [
        json.loads(line)
        for line in (inputs.run / METRICS_NAME).read_text(encoding="utf-8").splitlines()
    ]


# ---- preparation and discovery ----


def test_room_without_join_requests_waits_for_them(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    observed: list[dict[str, Any]] = []

    async def observe_and_stop(_delay: float) -> None:
        observed.append(status_document(inputs))
        controller.request_stop(signal.SIGTERM)
        await asyncio.sleep(0)

    controller, _operator, _bridge, spawns, _commands = make_controller(
        inputs,
        steps=[Step(make_progress(), make_result())],
        sleep=observe_and_stop,
    )

    assert run_controller(controller) == 128 + signal.SIGTERM

    assert spawns == []
    assert observed[0]["phase"] == "waiting"
    assert observed[0]["joined"] == 0
    assert observed[0]["expected_clients"] == 2
    assert observed[0]["rounds"] == 2
    assert observed[0]["clients"] == []
    status = status_document(inputs)
    assert status["status"] == "interrupted"
    assert status["phase"] == "interrupted"


def test_join_request_appearing_later_is_started_with_its_environment(
    tmp_path: Path,
) -> None:
    inputs = make_inputs(tmp_path)
    started = False

    async def join_later(_delay: float) -> None:
        nonlocal started
        if not started:
            started = True
            prepare_client(
                inputs,
                "client-1",
                environment={"BATTERYLAND_DATA_ROOT": "/data/client-one", "EXTRA": "yes"},
            )
        await asyncio.sleep(0)

    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs,
        steps=happy_steps(clients=("client-1",)),
        sleep=join_later,
        expected_exited={"client-1"},
    )

    assert run_controller(controller) == 0

    assert [spawn["name"] for spawn in spawns] == ["client-1"]
    spawn = spawns[0]
    assert spawn["environment"]["BATTERYLAND_DATA_ROOT"] == "/data/client-one"
    assert spawn["environment"]["EXTRA"] == "yes"
    assert spawn["environment"]["KEEP_ME"] == "yes"
    assert OPERATOR_TOKEN_ENV not in spawn["environment"]
    assert JOIN_SECRET_ENV not in spawn["environment"]
    assert spawn["secret"] == SECRET
    assert spawn["secret_mode"] == 0o600
    assert spawn["secret_path"].name == JOIN_SECRET_FILENAME
    assert SECRET not in " ".join(spawn["command"])
    assert TOKEN not in " ".join(spawn["command"])
    assert not spawn["secret_path"].exists()
    assert operator.create_calls[0][0].expected_clients == 2


def test_join_requests_are_never_started_twice(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    steps = happy_steps()
    steps[1:1] = [
        Step(make_progress(), make_result()),
        Step(make_progress(joined=("client-1",)), make_result()),
    ]
    controller, _operator, _bridge, spawns, _commands = make_controller(inputs, steps=steps)

    assert run_controller(controller) == 0

    assert [spawn["name"] for spawn in spawns] == ["client-1", "client-2"]


def test_more_join_requests_than_expected_clients_fails(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path, expected_clients=2)
    for name in ("client-1", "client-2", "client-3"):
        prepare_client(inputs, name)
    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs,
        steps=[Step(make_progress(), make_result())],
    )

    assert run_controller(controller) == 1

    assert len(spawns) == 2
    assert operator.abort_calls == [ROOM_ID]
    status = status_document(inputs)
    assert status["status"] == "failed"
    assert "More join requests" in status["error"]


def test_join_request_after_training_started_fails(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path, expected_clients=2)
    prepare_client(inputs, "client-1")
    late = False

    async def join_after_training(_delay: float) -> None:
        nonlocal late
        if not late:
            late = True
            prepare_client(inputs, "client-2")
        await asyncio.sleep(0)

    controller, operator, _bridge, _spawns, _commands = make_controller(
        inputs,
        steps=[
            Step(make_progress(status="training"), make_result()),
            Step(make_progress(status="training"), make_result()),
        ],
        sleep=join_after_training,
    )

    assert run_controller(controller) == 1

    assert operator.abort_calls == [ROOM_ID]
    status = status_document(inputs)
    assert status["status"] == "failed"
    assert "after training started" in status["error"]


def test_client_exiting_while_waiting_fails_with_the_join_detail(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    state = FakeState()
    state.failed["client-1"] = 9

    def summary_writer(directory: Path, name: str) -> None:
        if name == "client-1":
            write_client_summary(
                directory,
                name,
                status="failed",
                detail="客户端名称已被占用",
            )
        else:
            write_client_summary(directory, name)

    controller, operator, _bridge, _spawns, _commands = make_controller(
        inputs,
        state=state,
        steps=[Step(make_progress(), make_result())],
        summary_writer=summary_writer,
    )

    assert run_controller(controller) == 1

    assert operator.abort_calls == [ROOM_ID]
    status = status_document(inputs)
    assert status["status"] == "failed"
    assert "client-1" in status["error"]
    assert "status 9" in status["error"]
    assert "客户端名称已被占用" in status["error"]


def test_invalid_join_request_names_its_directory(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    directory = prepare_client(inputs, "client-1")
    write_join_request(inputs, directory, environment={"A": 1})  # type: ignore[dict-item]

    with pytest.raises(RoomPreparationError, match=str(directory)):
        discover_join_requests(inputs.run)


def test_join_request_for_another_room_is_ignored(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    directory = prepare_client(inputs, "client-1", join=False)
    write_join_request(inputs, directory, room=tmp_path / "other-room")

    assert discover_join_requests(inputs.run) == ()


def test_join_request_contract_name_must_match(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    directory = prepare_client(inputs, "client-1", contract_name="client-2", join=False)
    write_join_request(inputs, directory)

    with pytest.raises(RoomPreparationError, match="names 'client-2'"):
        discover_join_requests(inputs.run)


def test_duplicate_join_request_names_are_rejected(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    directory = prepare_client(inputs, "client-2", join=False)
    contract_path = directory / "federated.json"
    contract = json.loads(contract_path.read_text(encoding="utf-8"))
    contract["client"]["name"] = "client-1"
    contract_path.write_text(json.dumps(contract), encoding="utf-8")
    write_join_request(inputs, directory, name="client-1")

    with pytest.raises(RoomPreparationError, match="Duplicate"):
        discover_join_requests(inputs.run)


@pytest.mark.parametrize(
    "mutate",
    [
        lambda plan: plan.__setitem__("unknown", 1),
        lambda plan: plan.pop("expected_clients"),
        lambda plan: plan["strategy"].__setitem__("name", ""),
        lambda plan: plan.__setitem__("rounds", 0),
        lambda plan: plan.__setitem__("local_epochs", True),
        lambda plan: plan.__setitem__("expected_clients", 1),
        lambda plan: plan.__setitem__("initial_weights", "relative.pt"),
        lambda plan: plan.__setitem__("initial_weights", "/missing/model.pt"),
        lambda plan: plan["strategy"].__setitem__("parameters", []),
        lambda plan: plan.__setitem__("name", ""),
        lambda plan: plan.__setitem__("name", "   "),
        lambda plan: plan.__setitem__("name", 7),
    ],
)
def test_invalid_room_plan_fails_before_create(tmp_path: Path, mutate) -> None:
    inputs = make_inputs(tmp_path)
    rewrite_plan(inputs, mutate)
    controller, operator, bridge, _spawns, _commands = make_controller(inputs)

    assert run_controller(controller) == 1

    assert bridge.calls == []
    assert operator.create_calls == []
    status = status_document(inputs)
    assert status["status"] == "failed"


@pytest.mark.parametrize(
    "mutate",
    [
        lambda config: config["task"].__setitem__("params", {"rounds": 2}),
        lambda config: config["task"].__setitem__("type", "BatteryLifeRun"),
        lambda config: config["task"].__setitem__("params", []),
    ],
)
def test_wrong_native_config_fails_before_create(tmp_path: Path, mutate) -> None:
    inputs = make_inputs(tmp_path)
    rewrite_native(inputs, mutate)
    controller, operator, bridge, _spawns, _commands = make_controller(inputs)

    assert run_controller(controller) == 1

    assert bridge.calls == []
    assert operator.create_calls == []
    status = status_document(inputs)
    assert status["status"] == "failed"


# ---- happy path and artefacts ----


def test_two_client_happy_path_archives_the_last_round(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    controller, operator, _bridge, spawns, _commands = make_controller(inputs)

    assert run_controller(controller) == 0

    assert len(operator.create_calls) == 1
    spec, model = operator.create_calls[0]
    assert model == INITIAL_MODEL
    assert spec.rounds == 2
    assert spec.local_epochs == 1
    assert spec.expected_clients == 2
    assert spec.min_updates == 2
    assert spec.max_concurrent == 1
    assert spec.strategy.name == "fedavg"
    assert spec.join_timeout_seconds == 3600
    assert spec.round_timeout_seconds == 3600

    for spawn in spawns:
        assert spawn["secret"] == SECRET
        assert spawn["secret_mode"] == 0o600
        assert not spawn["secret_path"].exists()

    metrics = metrics_rows(inputs)
    assert [record["epoch"] for record in metrics] == [1, 2]
    assert metrics[0]["train"] == {"loss": 0.45}
    assert metrics[0]["validation"] == pytest.approx({"mape": 0.3})
    assert metrics[0]["test"] == {"mape": 0.5}

    assert (inputs.run / LAST_WEIGHTS).read_bytes() == LAST_MODEL
    assert not (inputs.run / "checkpoint" / "best").exists()

    best = json.loads((inputs.run / BEST_RESULT_NAME).read_text(encoding="utf-8"))
    assert best["selection_rule"] == "last_round"
    assert best["epoch"] == 2
    assert best["validation_best_round"] is None
    assert best["validation"] == pytest.approx({"mape": 0.2})
    assert best["test"] == pytest.approx({"mape": 0.3})
    assert best["test_predictions"] == []

    detail = json.loads((inputs.run / FEDERATED_CLIENTS_NAME).read_text(encoding="utf-8"))
    assert detail == {
        "selection_rule": "last_round",
        "best_round": None,
        "last_round": 2,
        "rounds": {
            "best": None,
            "last": {
                "round": 2,
                "clients": [
                    {
                        "name": "client-1",
                        "dataset": {"id": "dataset-1", "version": 1, "name": "demo"},
                        "samples": 4,
                        "train": {"loss": 0.5},
                        "evaluation": {
                            "validation": {"mape": 0.1},
                            "test": {"mape": 0.2},
                        },
                    },
                    {
                        "name": "client-2",
                        "dataset": {"id": "dataset-1", "version": 1, "name": "demo"},
                        "samples": 6,
                        "train": {"loss": 0.4},
                        "evaluation": {
                            "validation": {"mape": 0.3},
                            "test": {"mape": 0.4},
                        },
                    },
                ],
            },
        },
    }

    status = status_document(inputs)
    assert status["status"] == "completed"
    assert status["phase"] == "completed"
    assert status["room_id"] == ROOM_ID
    assert status["joined"] == 2
    assert status["completed_rounds"] == 2
    assert status["clients"] == ["client-1", "client-2"]
    assert operator.abort_calls == []
    assert operator.last_weights_calls == 1

    for path in inputs.run.rglob("*"):
        if not path.is_file():
            continue
        content = path.read_bytes()
        assert TOKEN.encode() not in content
        assert SECRET.encode() not in content


def test_plan_name_names_the_room_with_a_clean_label_and_eight_hex(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    rewrite_plan(inputs, lambda plan: plan.__setitem__("name", "Tongji room/2026"))
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    controller, operator, _bridge, _spawns, _commands = make_controller(inputs)

    assert run_controller(controller) == 0

    spec, _model = operator.create_calls[0]
    assert re.fullmatch(r"Tongji-room-2026-[0-9a-f]{8}", spec.name)


@pytest.mark.parametrize("name", [None, "absent", "  "])
def test_plan_name_must_be_a_non_blank_string_or_absent(tmp_path: Path, name: str | None) -> None:
    inputs = make_inputs(tmp_path)
    if name != "absent":
        rewrite_plan(inputs, lambda plan: plan.__setitem__("name", name))
    controller, operator, bridge, _spawns, _commands = make_controller(inputs)

    if name != "  ":
        prepare_client(inputs, "client-1")
        prepare_client(inputs, "client-2")
        assert run_controller(controller) == 0
        spec, _model = operator.create_calls[0]
        assert re.fullmatch(r"federated-room-execution-1-[0-9a-f]{32}", spec.name)
    else:
        assert run_controller(controller) == 1
        assert bridge.calls == []
        assert operator.create_calls == []


@pytest.mark.parametrize("scalers_on", [("client-1",), ("client-1", "client-2")])
def test_room_copies_client_scalers_and_the_last_bundle_selects_them(
    tmp_path: Path, scalers_on: tuple[str, ...]
) -> None:
    inputs = make_inputs(tmp_path)
    clients = {name: prepare_client(inputs, name) for name in ("client-1", "client-2")}
    means = {"client-1": 10.0, "client-2": 20.0}
    for name in scalers_on:
        write_client_scalers(clients[name], mean=means[name])
    controller, _operator, _bridge, _spawns, _commands = make_controller(inputs)

    assert run_controller(controller) == 0

    source = clients[scalers_on[0]]
    last_dir = inputs.run / LAST_WEIGHTS.parent
    for scaler in ("label_scaler", "life_class_scaler"):
        assert (last_dir / scaler).read_bytes() == (source / "checkpoint" / scaler).read_bytes()
    assert joblib.load(last_dir / "label_scaler").mean_[0] == pytest.approx(means[scalers_on[0]])

    scanned = LocalResultFiles(tmp_path).scan("run", terminal=True)
    assert scanned
    for artifact in scanned:
        artifact["origin"] = "provider_process"
    service = CheckpointService(
        units=object(),  # type: ignore[arg-type]
        root=tmp_path / "checkpoints",
        storage_root=tmp_path,
        limit=1024 * 1024,
    )

    selected = service._run_checkpoint_files(scanned)

    assert selected is not None
    assert {item["role"] for item in selected} == {
        "weights",
        "label_scaler",
        "life_class_scaler",
    }


def test_status_reports_phase_and_counts_during_training(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    observed: list[dict[str, Any]] = []

    async def observe(_delay: float) -> None:
        document = status_document(inputs)
        observed.append(document)
        await asyncio.sleep(0)

    controller, _operator, _bridge, _spawns, _commands = make_controller(inputs, sleep=observe)

    assert run_controller(controller) == 0

    training = [item for item in observed if item["phase"] == "training"]
    assert training
    assert any(item["completed_rounds"] == 1 for item in training)
    snapshot = next(item for item in training if item["completed_rounds"] == 1)
    assert snapshot["joined"] == 2
    assert snapshot["expected_clients"] == 2
    assert snapshot["rounds"] == 2
    assert snapshot["clients"] == ["client-1", "client-2"]


def test_metrics_rows_average_each_client_reported_metric(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    round_one = {
        "client-1": {"loss": 0.5, "val_mape": 0.2, "val_rmse": 0.1, "test_mape": 0.4},
        "client-2": {"loss": 0.4, "val_mape": 0.4, "test_mape": 0.6},
    }
    round_two = {
        "client-1": {"loss": 0.3, "val_mape": 0.6, "val_rmse": 0.3, "test_mape": 0.8},
        "client-2": {"loss": 0.1, "val_mape": 0.2, "test_mape": 0.4},
    }

    def summary_writer(directory: Path, name: str) -> None:
        write_client_summary(directory, name, metrics=round_two[name])

    controller, _operator, _bridge, _spawns, _commands = make_controller(
        inputs,
        steps=happy_steps(metrics_by_round={1: round_one, 2: round_two}),
        summary_writer=summary_writer,
    )

    assert run_controller(controller) == 0

    rows = metrics_rows(inputs)
    assert rows[0]["train"] == {"loss": 0.45}
    assert rows[0]["validation"] == pytest.approx({"mape": 0.3, "rmse": 0.1})
    assert rows[0]["test"] == {"mape": 0.5}
    assert rows[1]["train"] == {"loss": 0.2}
    assert rows[1]["validation"] == pytest.approx({"mape": 0.4, "rmse": 0.3})
    assert rows[1]["test"] == pytest.approx({"mape": 0.6})


def test_metrics_train_is_empty_without_a_finite_loss_from_every_client(
    tmp_path: Path,
) -> None:
    record = make_round(
        1,
        metrics={
            "client-1": {"loss": 0.5, "val_mape": 0.2},
            "client-2": {"val_mape": 0.4},
        },
    )
    result = make_result(status="completed", completed=1, records=[record], rounds=1)

    next_round = emit_rounds(
        experiment_dir=tmp_path,
        rounds=1,
        result=result,
        next_round=1,
        final=True,
    )

    assert next_round == 2
    [row] = [
        json.loads(line)
        for line in (tmp_path / METRICS_NAME).read_text(encoding="utf-8").splitlines()
    ]
    assert row["train"] == {}
    assert row["validation"] == pytest.approx({"mape": 0.3})


def test_null_final_contributes_to_neither_mean(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")

    def summary_writer(directory: Path, name: str) -> None:
        write_client_summary(
            directory,
            name,
            final=None if name == "client-2" else "default",
        )

    controller, _operator, _bridge, _spawns, _commands = make_controller(
        inputs, summary_writer=summary_writer
    )

    assert run_controller(controller) == 0

    best = json.loads((inputs.run / BEST_RESULT_NAME).read_text(encoding="utf-8"))
    assert best["validation"] == {"mape": 0.1}
    assert best["test"] == {"mape": 0.2}
    detail = json.loads((inputs.run / FEDERATED_CLIENTS_NAME).read_text(encoding="utf-8"))
    clients = {item["name"]: item for item in detail["rounds"]["last"]["clients"]}
    assert clients["client-2"]["evaluation"] == {"validation": {}, "test": {}}


def test_no_final_evaluations_write_empty_stages(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")

    def summary_writer(directory: Path, name: str) -> None:
        write_client_summary(directory, name, final=None)

    controller, _operator, _bridge, _spawns, _commands = make_controller(
        inputs, summary_writer=summary_writer
    )

    assert run_controller(controller) == 0

    best = json.loads((inputs.run / BEST_RESULT_NAME).read_text(encoding="utf-8"))
    assert best["validation"] == {}
    assert best["test"] == {}


@pytest.mark.parametrize(
    "mode",
    ["missing", "malformed", "wrong-status", "zero-samples", "non-finite", "missing-final"],
)
def test_invalid_client_summary_fails_without_success_result(tmp_path: Path, mode: str) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    options: dict[str, Any] = {}
    if mode == "missing":
        options["write_summaries"] = False
    elif mode == "malformed":
        options["summary_writer"] = lambda directory, _name: (
            directory / CLIENT_SUMMARY_NAME
        ).write_text("{", encoding="utf-8")
    elif mode == "wrong-status":
        options["summary_writer"] = lambda directory, name: write_client_summary(
            directory, name, status="failed"
        )
    elif mode == "zero-samples":
        options["summary_writer"] = lambda directory, name: write_client_summary(
            directory, name, samples=0
        )
    elif mode == "non-finite":
        options["summary_writer"] = lambda directory, name: write_client_summary(
            directory, name, metrics={"loss": float("nan")}
        )
    else:
        options["summary_writer"] = _drop_final
    controller, operator, _bridge, spawns, _commands = make_controller(inputs, **options)

    assert run_controller(controller) == 1

    assert operator.last_weights_calls == 1
    assert operator.abort_calls == [ROOM_ID]
    assert not (inputs.run / FEDERATED_CLIENTS_NAME).exists()
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    assert not (inputs.run / LAST_WEIGHTS).exists()
    assert not (inputs.run / ROOM_RESULT_NAME).exists()
    for spawn in spawns:
        assert not spawn["secret_path"].exists()
    assert status_document(inputs)["status"] == "failed"


@pytest.mark.parametrize("mismatch", ["samples", "metrics"])
def test_client_summary_must_match_the_server_last_round(tmp_path: Path, mismatch: str) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    if mismatch == "samples":

        def summary_writer(directory: Path, name: str) -> None:
            write_client_summary(
                directory,
                name,
                samples=5 if name == "client-1" else CLIENT_SAMPLES[name],
            )

        expected_error = "sample counts do not match"
    else:

        def summary_writer(directory: Path, name: str) -> None:
            write_client_summary(
                directory,
                name,
                metrics=(
                    {"loss": 0.9, "val_mape": 0.2, "test_mape": 0.4} if name == "client-2" else None
                ),
            )

        expected_error = "local metrics do not match"
    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs, summary_writer=summary_writer
    )

    assert run_controller(controller) == 1

    assert operator.abort_calls == [ROOM_ID]
    assert not (inputs.run / FEDERATED_CLIENTS_NAME).exists()
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    assert expected_error in status_document(inputs)["error"]


def _drop_final(directory: Path, name: str) -> None:
    write_client_summary(directory, name)
    path = directory / CLIENT_SUMMARY_NAME
    document = json.loads(path.read_text(encoding="utf-8"))
    document.pop("final")
    path.write_text(json.dumps(document), encoding="utf-8")


# ---- create, monitor and cleanup failures ----


def test_bridge_failure_happens_before_create(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    failure = RuntimeError("bridge exploded")
    controller, operator, bridge, _spawns, _commands = make_controller(
        inputs, bridge=FakeBridge([], failure=failure)
    )

    assert run_controller(controller) == 1

    assert len(bridge.calls) == 1
    assert operator.create_calls == []
    status = status_document(inputs)
    assert status["status"] == "failed"
    assert status["phase"] == "failed"
    assert not list(inputs.run.glob(".initial-model-*"))


def test_sidecar_is_persisted_before_the_create_response_is_validated(
    tmp_path: Path,
) -> None:
    inputs = make_inputs(tmp_path)
    wrong = RoomCreated(
        room_id=ROOM_ID,
        join_secret=SECRET,
        status="waiting",
        rounds=3,
        expected_clients=2,
    )
    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs, steps=[], created=wrong
    )

    assert run_controller(controller) == 1

    sidecar = json.loads((inputs.run / ROOM_SIDECAR_NAME).read_text(encoding="utf-8"))
    assert sidecar["room_id"] == ROOM_ID
    assert SECRET not in json.dumps(sidecar)
    assert operator.abort_calls == [ROOM_ID]
    assert spawns == []


def test_ambiguous_create_with_one_empty_waiting_room_is_aborted_once(
    tmp_path: Path,
) -> None:
    inputs = make_inputs(tmp_path)
    controller, operator, _bridge, _spawns, _commands = make_controller(
        inputs,
        create_error=AmbiguousCreateError("transport outcome unknown"),
        rooms=lambda: [_summary(operator.create_calls[0][0].name)],
    )

    assert run_controller(controller) == 1

    assert len(operator.create_calls) == 1
    assert operator.list_calls == 1
    assert operator.abort_calls == ["reconciled-room"]
    sidecar_text = (inputs.run / ROOM_SIDECAR_NAME).read_text(encoding="utf-8")
    sidecar = json.loads(sidecar_text)
    assert sidecar["room_id"] == "reconciled-room"
    assert sidecar["status"] == "needs_reconciliation"
    assert SECRET not in sidecar_text
    assert TOKEN not in sidecar_text
    status = status_document(inputs)
    assert status["status"] == "failed"
    assert "was confirmed aborted" in status["error"]


@pytest.mark.parametrize("abort_kind", ["raises", "not-terminal", "wrong-reason", "wrong-room"])
def test_ambiguous_create_unconfirmed_abort_keeps_the_reconciliation_sidecar(
    tmp_path: Path, abort_kind: str
) -> None:
    inputs = make_inputs(tmp_path)
    options: dict[str, Any] = {"create_error": AmbiguousCreateError("transport outcome unknown")}
    if abort_kind == "raises":
        options["abort_error"] = OperatorError("abort transport failed")
    elif abort_kind == "not-terminal":
        options["abort_result"] = make_progress(status="waiting")
    elif abort_kind == "wrong-reason":
        options["abort_result"] = make_progress(
            status="failed", failure=FailureInfo(reason="error", detail="")
        )
    else:
        options["abort_result"] = make_progress(
            status="failed",
            failure=FailureInfo(reason="aborted", detail=""),
            room_id="different-room",
        )
    controller, operator, _bridge, _spawns, _commands = make_controller(inputs, **options)
    operator.rooms = lambda: [_summary(operator.create_calls[0][0].name)]

    assert run_controller(controller) == 1

    assert len(operator.create_calls) == 1
    assert operator.abort_calls == ["reconciled-room"]
    sidecar = json.loads((inputs.run / ROOM_SIDECAR_NAME).read_text(encoding="utf-8"))
    assert sidecar["status"] == "needs_reconciliation"
    status = status_document(inputs)
    assert status["status"] == "failed"
    assert "could not be confirmed aborted" in status["error"]


@pytest.mark.parametrize("case", ["zero", "multiple", "unavailable"])
def test_ambiguous_create_without_one_identified_room_fails_closed(
    tmp_path: Path, case: str
) -> None:
    inputs = make_inputs(tmp_path)
    options: dict[str, Any] = {"create_error": AmbiguousCreateError("transport outcome unknown")}
    controller, operator, _bridge, _spawns, _commands = make_controller(inputs, **options)
    if case == "zero":
        operator.rooms = lambda: [_summary("different-room-name")]
    elif case == "multiple":
        operator.rooms = lambda: [
            _summary(operator.create_calls[0][0].name),
            _summary(operator.create_calls[0][0].name, joined=1),
        ]
    else:
        operator.list_error = OperatorError("list unavailable")

    assert run_controller(controller) == 1

    assert len(operator.create_calls) == 1
    assert operator.abort_calls == []
    assert not (inputs.run / ROOM_SIDECAR_NAME).exists()


def test_child_failure_aborts_the_room_and_cleans_up(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    state = FakeState()
    state.failed["client-2"] = 7
    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs,
        state=state,
        steps=[Step(make_progress(), make_result())],
    )

    assert run_controller(controller) == 1

    assert operator.abort_calls == [ROOM_ID]
    assert operator.last_weights_calls == 0
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    assert not (inputs.run / LAST_WEIGHTS).exists()
    for spawn in spawns:
        assert not spawn["secret_path"].exists()
    status = status_document(inputs)
    assert status["status"] == "failed"
    assert "exited with status 7" in status["error"]
    assert TOKEN not in status["error"]
    assert SECRET not in status["error"]


def test_premature_zero_exit_is_not_success(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    state = FakeState()
    state.premature_zero.add("client-1")
    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs,
        state=state,
        steps=[Step(make_progress(), make_result())],
    )

    assert run_controller(controller) == 1

    assert operator.abort_calls == [ROOM_ID]
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    for spawn in spawns:
        assert not spawn["secret_path"].exists()
    assert status_document(inputs)["status"] == "failed"


def test_server_404_fails_without_creating_another_room(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs,
        progress_error=OperatorNotFoundError("room gone", status_code=404),
        steps=[],
    )

    assert run_controller(controller) == 1

    assert len(operator.create_calls) == 1
    assert operator.list_calls == 0
    assert operator.abort_calls == [ROOM_ID]
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    for spawn in spawns:
        assert not spawn["secret_path"].exists()
    status = status_document(inputs)
    assert status["status"] == "failed"
    assert "404" in status["error"]


def test_sigint_aborts_and_writes_interrupted_status(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    stop_once = True

    async def interrupt_sleep(_delay: float) -> None:
        nonlocal stop_once
        if stop_once:
            stop_once = False
            controller.request_stop(signal.SIGINT)
        await asyncio.sleep(0)

    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs,
        steps=[Step(make_progress(joined=("client-1",)), make_result())],
        sleep=interrupt_sleep,
    )

    assert run_controller(controller) == 128 + signal.SIGINT

    assert operator.abort_calls == [ROOM_ID]
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    for spawn in spawns:
        assert not spawn["secret_path"].exists()
    status = status_document(inputs)
    assert status["status"] == "interrupted"
    assert status["phase"] == "interrupted"


def test_completed_result_must_contain_every_round(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    controller, operator, _bridge, _spawns, _commands = make_controller(
        inputs,
        steps=[
            Step(
                make_progress(status="completed", round_number=2),
                make_result(status="completed", completed=1, records=[make_round(1)]),
            )
        ],
    )

    assert run_controller(controller) == 1

    assert operator.abort_calls == [ROOM_ID]
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    assert status_document(inputs)["status"] == "failed"


def test_local_archive_failure_removes_the_success_result(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    controller, operator, _bridge, _spawns, _commands = make_controller(inputs)

    def fail_room_result(_result: RoomResult) -> None:
        raise RoomRunError("room result archive failed")

    monkeypatch.setattr(controller, "_archive_room_result", fail_room_result)

    assert run_controller(controller) == 1

    assert operator.last_weights_calls == 1
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    assert status_document(inputs)["status"] == "failed"


@pytest.mark.parametrize(
    "payload",
    [
        b"server-secret-not-safetensors",
        NONFINITE_LAST_MODEL,
    ],
    ids=["malformed", "non-finite"],
)
def test_invalid_last_weights_fail_without_success_archive(tmp_path: Path, payload: bytes) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs, last_weights_bytes=payload
    )

    assert run_controller(controller) == 1

    assert operator.last_weights_calls == 1
    assert operator.abort_calls == [ROOM_ID]
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    assert not (inputs.run / LAST_WEIGHTS).exists()
    assert not (inputs.run / ROOM_RESULT_NAME).exists()
    for spawn in spawns:
        assert not spawn["secret_path"].exists()
    status = status_document(inputs)
    assert status["status"] == "failed"
    assert "valid finite safetensors" in status["error"]
    if payload.startswith(b"server-secret"):
        assert "server-secret" not in status["error"]


@pytest.mark.parametrize(
    "error",
    [
        OperatorNotFoundError("last weights gone", status_code=404),
        OperatorError("last weights unavailable"),
    ],
    ids=["not-found", "operator-error"],
)
def test_last_weights_operator_errors_fail_closed_without_retry(
    tmp_path: Path, error: Exception
) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs, last_weights_error=error
    )

    assert run_controller(controller) == 1

    assert len(operator.create_calls) == 1
    assert operator.list_calls == 0
    assert operator.last_weights_calls == 1
    assert operator.abort_calls == [ROOM_ID]
    for name in (
        BEST_RESULT_NAME,
        FEDERATED_CLIENTS_NAME,
        LAST_WEIGHTS,
        ROOM_RESULT_NAME,
    ):
        assert not (inputs.run / name).exists()
    for spawn in spawns:
        assert not spawn["secret_path"].exists()
    status = status_document(inputs)
    assert status["status"] == "failed"
    if isinstance(error, OperatorNotFoundError):
        assert "404" in status["error"]


@pytest.mark.parametrize("reason", ["join_timeout", "too_few_updates"])
def test_failed_room_progress_and_result_persist_failure_evidence(
    tmp_path: Path, reason: FailureReason
) -> None:
    inputs = make_inputs(tmp_path)
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")
    failure = FailureInfo(reason=reason, detail="room stopped early")
    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs,
        steps=[
            Step(
                make_progress(status="failed", failure=failure),
                make_result(status="failed", failure=failure),
            )
        ],
    )

    assert run_controller(controller) == 1

    assert operator.result_calls == 1
    assert operator.last_weights_calls == 0
    assert operator.abort_calls == [ROOM_ID]
    room_result = json.loads((inputs.run / ROOM_RESULT_NAME).read_text(encoding="utf-8"))
    assert room_result["status"] == "failed"
    assert room_result["failure"]["reason"] == reason
    for name in (BEST_RESULT_NAME, FEDERATED_CLIENTS_NAME, LAST_WEIGHTS):
        assert not (inputs.run / name).exists()
    for spawn in spawns:
        assert not spawn["secret_path"].exists()
    assert status_document(inputs)["status"] == "failed"


@pytest.mark.parametrize(
    ("strategy", "parameters"),
    [
        ("fedprox", {"mu": 0.2}),
        ("fedopt", {"server_optimizer": "adam", "server_lr": 0.05}),
    ],
)
def test_strategy_and_round_settings_reach_the_room_unchanged(
    tmp_path: Path,
    strategy: str,
    parameters: dict[str, Any],
) -> None:
    inputs = make_inputs(tmp_path, rounds=3)
    rewrite_plan(
        inputs,
        lambda plan: plan.__setitem__("strategy", {"name": strategy, "parameters": parameters}),
    )
    prepare_client(inputs, "client-1")
    prepare_client(inputs, "client-2")

    def summary_writer(directory: Path, name: str) -> None:
        write_client_summary(directory, name, round_number=3)

    controller, operator, _bridge, _spawns, _commands = make_controller(
        inputs,
        steps=happy_steps(3),
        summary_writer=summary_writer,
    )

    assert run_controller(controller) == 0

    spec, _model = operator.create_calls[0]
    assert spec.strategy.name == strategy
    assert spec.strategy.parameters == parameters
    assert spec.rounds == 3
    rows = metrics_rows(inputs)
    assert [row["epoch"] for row in rows] == [1, 2, 3]


def test_default_spawn_keeps_the_controller_process_group(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    captured: dict[str, Any] = {}

    class Dummy:
        pid = 123

    def fake_popen(command: list[str], **kwargs: Any) -> Dummy:
        captured["command"] = command
        captured.update(kwargs)
        return Dummy()

    monkeypatch.setattr(room_controller.subprocess, "Popen", fake_popen)
    directory = tmp_path / "client"
    directory.mkdir()

    process = room_controller._spawn_process(["python", "runner.py"], directory, {"A": "1"})

    assert process.pid == 123
    assert captured["start_new_session"] is False
    assert captured["cwd"] == directory
    assert captured["env"] == {"A": "1"}
    assert (directory / "console.log").exists()


def test_bridge_writer_uses_room_model_operation_and_verifies_the_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    target = tmp_path / "initial.safetensors"
    source = tmp_path / "source.safetensors"
    source.write_bytes(b"source")
    captured: dict[str, Any] = {}

    def fake_run(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        captured["command"] = list(command)
        request = json.loads(kwargs["input"])
        captured.update(request)
        Path(request["target"]).write_bytes(INITIAL_MODEL)
        return subprocess.CompletedProcess(
            command,
            0,
            stdout=json.dumps(
                {
                    "ok": True,
                    "data": {
                        "sha256": hashlib.sha256(INITIAL_MODEL).hexdigest(),
                        "size": len(INITIAL_MODEL),
                    },
                }
            ),
            stderr="",
        )

    monkeypatch.setattr(room_controller.subprocess, "run", fake_run)
    writer = BridgeModelWriter(
        provider_root=tmp_path,
        runtime_root=tmp_path,
        environment={"A": "1"},
    )
    expected_bridge = Path(room_controller.__file__).resolve().parents[2] / "bridge.py"
    assert writer._bridge_path == expected_bridge

    result = writer(config={"task": "federated"}, target=target, source=source)

    assert captured["command"][1] == str(expected_bridge)
    assert Path(captured["command"][1]).is_file()
    assert captured["operation"] == operations.WRITE_ROOM_MODEL
    assert captured["source"] == str(source)
    assert captured["target"] == str(target)
    assert captured["config"] == {"task": "federated"}
    assert result == {
        "sha256": hashlib.sha256(INITIAL_MODEL).hexdigest(),
        "size": len(INITIAL_MODEL),
    }


def test_room_preparation_rejects_unavailable_directories(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    with pytest.raises(RoomPreparationError):
        RoomController(
            experiment_dir=inputs.run,
            provider_root=inputs.provider,
            runtime_root=inputs.runtime,
            server_url="",
            operator_token=TOKEN,
        )
    with pytest.raises(RoomPreparationError):
        RoomController(
            experiment_dir=inputs.run,
            provider_root=inputs.provider,
            runtime_root=inputs.runtime,
            server_url=SERVER,
            operator_token="",
        )


def _summary(name: str, *, status: RoomStatus = "waiting", joined: int = 0) -> RoomSummary:
    return RoomSummary(
        room_id="reconciled-room",
        name=name,
        status=status,
        round=0,
        rounds=2,
        expected_clients=2,
        joined=joined,
        best_round=None,
        failure=None,
    )

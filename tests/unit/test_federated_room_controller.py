"""Room-controller tests with scripted operator, bridge and client processes.

The tests never start a server, a training interpreter or a GPU.  They build a
real prepared run directory, use the real operator models and join-secret
helper, and replace only the network operator, the training bridge and the
child-process launcher.  This keeps the room lifecycle, file permissions,
cleanup order and result archive deterministic.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import signal
import stat
import subprocess
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import numpy as np
import pytest
import yaml
from safetensors.numpy import save as save_safetensors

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

TOKEN = "operator-token-room-controller-not-for-files"
SECRET = "join-secret-room-controller-not-for-files"
SERVER = "http://federated.test"
ROOM_ID = "room-1"
INITIAL_MODEL = b"initial-safetensors-from-bridge"
type RoomStatus = Literal["waiting", "training", "completed", "failed"]
type FailureReason = Literal["join_timeout", "too_few_updates"]
CLIENT_SUMMARY_NAME = "federated-client.json"
CLIENT_SAMPLES = {"client-1": 4, "client-2": 6}
CLIENT_LOSSES = {"client-1": 0.5, "client-2": 0.4}
LAST_MODEL = save_safetensors({"weight": np.array([1.0, -2.0], dtype=np.float32)})
NONFINITE_LAST_MODEL = save_safetensors({"weight": np.array([float("nan")], dtype=np.float32)})


# ---- prepared inputs ----


@dataclass(frozen=True, slots=True)
class Inputs:
    run: Path
    provider: Path
    runtime: Path
    config_bytes: bytes
    federated_bytes: bytes


def _split_document(
    train: tuple[str, ...], val: tuple[str, ...], test: tuple[str, ...]
) -> dict[str, object]:
    return {
        "dataset": "demo",
        "train": list(train),
        "val": list(val),
        "test": list(test),
    }


def make_inputs(tmp_path: Path) -> Inputs:
    run = tmp_path / "run"
    run.mkdir()
    provider = tmp_path / "provider"
    runtime = tmp_path / "runtime"
    provider.mkdir()
    runtime.mkdir()
    inputs = tmp_path / "inputs"
    inputs.mkdir()
    client_paths = []
    for index, name in enumerate(("client-1", "client-2"), start=1):
        path = inputs / f"client-{index}.json"
        path.write_text(json.dumps(_split_document((f"{name}.pkl",), (), ())), encoding="utf-8")
        client_paths.append(path)
    val_path = inputs / "val.json"
    val_path.write_text(json.dumps(_split_document((), ("val.pkl",), ())), encoding="utf-8")
    test_path = inputs / "test.json"
    test_path.write_text(json.dumps(_split_document((), (), ("test.pkl",))), encoding="utf-8")
    federated = {
        "version": 1,
        "strategy": {"name": "fedavg", "parameters": {}},
        "rounds": 2,
        "local_epochs": 1,
        "clients": [
            {"name": "client-1", "split_file": str(client_paths[0])},
            {"name": "client-2", "split_file": str(client_paths[1])},
        ],
        "val": str(val_path),
        "test": str(test_path),
        "initial_weights": None,
        "selection": {
            "stage": "validation",
            "metric": "mape",
            "direction": "lowest",
        },
    }
    federated_bytes = json.dumps(federated, indent=2).encode() + b"\n"
    (run / "federated.json").write_bytes(federated_bytes)
    native = {
        "mate": {"experiment": "federated-room", "seed": 7, "device": "cpu"},
        "task": {
            "type": TASK_TYPE,
            "params": {
                "strategy": {"name": "fedavg", "parameters": {}},
                "rounds": 2,
                "local_epochs": 1,
            },
        },
        "datafactory": {"type": "BatteryLifeDatasetFactory", "params": {}},
    }
    config_bytes = yaml.safe_dump(native, sort_keys=False).encode()
    (run / "config.yaml").write_bytes(config_bytes)
    return Inputs(run, provider, runtime, config_bytes, federated_bytes)


def rewrite_native(inputs: Inputs, mutate) -> None:
    config = yaml.safe_load((inputs.run / "config.yaml").read_text(encoding="utf-8"))
    mutate(config)
    (inputs.run / "config.yaml").write_text(
        yaml.safe_dump(config, sort_keys=False), encoding="utf-8"
    )


def configure_room(
    inputs: Inputs,
    *,
    strategy: str = "fedavg",
    parameters: dict[str, Any] | None = None,
    rounds: int = 2,
    local_epochs: int = 1,
    mutate_native: Callable[[dict[str, Any]], None] | None = None,
) -> Inputs:
    parameters = parameters or {}
    federated = json.loads((inputs.run / "federated.json").read_text(encoding="utf-8"))
    federated["strategy"] = {"name": strategy, "parameters": parameters}
    federated["rounds"] = rounds
    federated["local_epochs"] = local_epochs
    federated_bytes = json.dumps(federated, indent=2).encode() + b"\n"
    (inputs.run / "federated.json").write_bytes(federated_bytes)
    native = yaml.safe_load((inputs.run / "config.yaml").read_text(encoding="utf-8"))
    native["task"]["params"]["strategy"] = {
        "name": strategy,
        "parameters": parameters,
    }
    native["task"]["params"]["rounds"] = rounds
    native["task"]["params"]["local_epochs"] = local_epochs
    if mutate_native is not None:
        mutate_native(native)
    config_bytes = yaml.safe_dump(native, sort_keys=False).encode()
    (inputs.run / "config.yaml").write_bytes(config_bytes)
    return Inputs(
        inputs.run,
        inputs.provider,
        inputs.runtime,
        config_bytes,
        federated_bytes,
    )


def write_client_summary(
    directory: Path,
    name: str,
    *,
    samples: int | None = None,
    loss: float | None = None,
    status: str = "completed",
    room: str = ROOM_ID,
    round_number: int = 2,
    rounds: list[dict[str, Any]] | None = None,
) -> None:
    sample_count = CLIENT_SAMPLES[name] if samples is None else samples
    loss_value = CLIENT_LOSSES[name] if loss is None else loss
    document = {
        "client": name,
        "room": room,
        "status": status,
        "best_round": round_number,
        "rounds_trained": round_number,
        "failure": None,
        "detail": "",
        "rounds": rounds
        if rounds is not None
        else [
            {
                "round": number,
                "samples": sample_count,
                "metrics": {"loss": loss_value},
                "seconds": 0.1,
            }
            for number in range(1, round_number + 1)
        ],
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
        expected = {"client-1", "client-2"}
        if self.state.exited != expected:
            raise AssertionError("last weights fetched before clients exited")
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
) -> RoomProgress:
    return RoomProgress(
        room_id=room_id,
        name="federated-room",
        status=status,
        round=round_number,
        rounds=rounds,
        expected_clients=2,
        min_updates=2,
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


def make_round(number: int) -> RoundResult:
    return RoundResult(
        round=number,
        clients=["client-1", "client-2"],
        samples=sum(CLIENT_SAMPLES.values()),
        client_metrics={
            "client-1": {"loss": CLIENT_LOSSES["client-1"]},
            "client-2": {"loss": CLIENT_LOSSES["client-2"]},
        },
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


def happy_steps(rounds: int = 2) -> list[Step]:
    steps = [
        Step(make_progress(joined=("client-1",), rounds=rounds), make_result(rounds=rounds)),
        Step(
            make_progress(joined=("client-1", "client-2"), rounds=rounds),
            make_result(rounds=rounds),
        ),
    ]
    records: list[RoundResult] = []
    for number in range(1, rounds + 1):
        records.append(make_round(number))
        status: RoomStatus = "completed" if number == rounds else "training"
        steps.append(
            Step(
                make_progress(
                    status=status,
                    round_number=number,
                    joined=("client-1", "client-2"),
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
    **operator_options: Any,
) -> tuple[RoomController, FakeOperator, FakeBridge, list[dict[str, Any]], list]:
    state = state or FakeState()
    events: list[str] = []
    bridge = bridge or FakeBridge(events)
    operator = FakeOperator(
        state,
        events=bridge.events,
        steps=steps if steps is not None else happy_steps(),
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


# ---- tests ----


def test_two_client_happy_path_archives_the_last_round(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    state = FakeState()
    events: list[str] = []
    bridge = FakeBridge(events)
    controller, operator, bridge, spawns, _commands = make_controller(
        inputs, state=state, bridge=bridge
    )

    assert run_controller(controller) == 0

    assert TOKEN not in repr(controller)
    assert events[:2] == ["bridge", "create"]
    assert operator.closed is True
    assert len(operator.create_calls) == 1
    spec, model = operator.create_calls[0]
    assert model == INITIAL_MODEL
    assert spec.rounds == 2
    assert spec.local_epochs == 1
    assert spec.expected_clients == 2
    assert spec.min_updates == 2
    assert spec.max_concurrent == 1
    assert spec.strategy.name == "fedavg"

    client_root = controller.client_root
    assert client_root is not None
    assert client_root.parent == inputs.run.parent
    assert not client_root.is_relative_to(inputs.run)
    assert stat.S_IMODE(client_root.stat().st_mode) == 0o700
    client_dirs = sorted(client_root.glob("client-*"))
    assert len(client_dirs) == 2
    for directory in client_dirs:
        assert stat.S_IMODE(directory.stat().st_mode) == 0o700
        assert (directory / "config.yaml").read_bytes() == inputs.config_bytes
        assert (directory / "federated.json").read_bytes() == inputs.federated_bytes

    assert {spawn["name"] for spawn in spawns} == {"client-1", "client-2"}
    for spawn in spawns:
        assert spawn["secret"] == SECRET
        assert spawn["secret_mode"] == 0o600
        assert spawn["secret_path"].name == JOIN_SECRET_FILENAME
        assert SECRET not in " ".join(spawn["command"])
        assert TOKEN not in " ".join(spawn["command"])
        assert spawn["environment"]["KEEP_ME"] == "yes"
        assert OPERATOR_TOKEN_ENV not in spawn["environment"]
        assert JOIN_SECRET_ENV not in spawn["environment"]
        assert not spawn["secret_path"].exists()

    metrics = [
        json.loads(line)
        for line in (inputs.run / METRICS_NAME).read_text(encoding="utf-8").splitlines()
    ]
    assert [record["epoch"] for record in metrics] == [1, 2]
    assert all(record["train"] == {} for record in metrics)
    assert metrics[0]["validation"] == {"mape": 0.1}
    assert metrics[0]["test"] == {"mape": 0.2}
    assert metrics[1]["validation"] == {"mape": 0.2}

    weights = (inputs.run / LAST_WEIGHTS).read_bytes()
    assert weights == LAST_MODEL
    assert not (inputs.run / "checkpoint" / "best").exists()
    assert not (inputs.run / "checkpoint" / "last" / "label_scaler").exists()
    assert not (inputs.run / "checkpoint" / "last" / "life_class_scaler").exists()

    best = json.loads((inputs.run / BEST_RESULT_NAME).read_text(encoding="utf-8"))
    assert best["selection_rule"] == "last_round"
    assert best["epoch"] == 2
    assert best["validation_best_round"] is None
    assert best["validation"] == {"mape": 0.2}
    assert best["test"] == {"mape": 0.4}
    assert best["test_predictions"] == []
    assert "train" not in best

    sidecar_text = (inputs.run / ROOM_SIDECAR_NAME).read_text(encoding="utf-8")
    sidecar = json.loads(sidecar_text)
    assert sidecar["room_id"] == ROOM_ID
    assert sidecar["name"] == spec.name
    assert SECRET not in sidecar_text
    assert TOKEN not in sidecar_text

    room_result = json.loads((inputs.run / ROOM_RESULT_NAME).read_text(encoding="utf-8"))
    assert room_result["room_id"] == ROOM_ID
    assert room_result["status"] == "completed"
    assert len(room_result["round_results"]) == 2

    detail_text = (inputs.run / FEDERATED_CLIENTS_NAME).read_text(encoding="utf-8")
    detail = json.loads(detail_text)
    assert detail["selection_rule"] == "last_round"
    assert detail["best_round"] is None
    assert detail["last_round"] == 2
    assert detail["rounds"]["best"] is None
    assert detail["rounds"]["last"] == {
        "round": 2,
        "clients": [
            {
                "name": "client-1",
                "samples": 4,
                "train": {"loss": 0.5},
                "evaluation": {},
            },
            {
                "name": "client-2",
                "samples": 6,
                "train": {"loss": 0.4},
                "evaluation": {},
            },
        ],
    }
    assert SECRET not in detail_text
    assert TOKEN not in detail_text

    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "completed"
    assert status["room_id"] == ROOM_ID
    assert operator.abort_calls == []
    assert operator.last_weights_calls == 1

    for path in inputs.run.rglob("*"):
        if not path.is_file():
            continue
        content = path.read_bytes()
        assert TOKEN.encode() not in content
        assert SECRET.encode() not in content


@pytest.mark.parametrize(
    "mutate",
    [
        lambda config: config["task"]["params"].__setitem__("rounds", 3),
        lambda config: config["task"]["params"].__setitem__("local_epochs", 3),
        lambda config: config["task"]["params"]["strategy"].__setitem__("name", "fedprox"),
        lambda config: config["task"]["params"]["strategy"]["parameters"].__setitem__("mu", 0.5),
        lambda config: config["task"].__setitem__("type", "BatteryLifeRun"),
        lambda config: config["task"]["params"].__setitem__("clients", ["client-1", "other"]),
    ],
)
def test_wrong_native_config_fails_before_create(tmp_path: Path, mutate) -> None:
    inputs = make_inputs(tmp_path)
    rewrite_native(inputs, mutate)
    controller, operator, bridge, _spawns, _commands = make_controller(inputs)

    assert run_controller(controller) == 1

    assert bridge.calls == []
    assert operator.create_calls == []
    assert not (inputs.run / ROOM_SIDECAR_NAME).exists()
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"


def test_bridge_failure_happens_before_create(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    failure = RuntimeError("bridge exploded")
    controller, operator, bridge, _spawns, _commands = make_controller(
        inputs, bridge=FakeBridge([], failure=failure)
    )

    assert run_controller(controller) == 1

    assert len(bridge.calls) == 1
    assert operator.create_calls == []
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"


def test_unsafe_client_name_fails_before_create(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    federated = json.loads((inputs.run / "federated.json").read_text(encoding="utf-8"))
    federated["clients"][0]["name"] = "../client-1"
    (inputs.run / "federated.json").write_text(json.dumps(federated), encoding="utf-8")
    controller, operator, bridge, _spawns, _commands = make_controller(inputs)

    assert run_controller(controller) == 1

    assert bridge.calls == []
    assert operator.create_calls == []
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"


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


def test_join_secret_file_is_deleted_when_that_client_joins(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    state = FakeState()
    spawned: list[tuple[str, Path]] = []
    observed: dict[str, bool] = {}

    def factory(command: list[str], directory: Path, environment: dict[str, str]) -> FakeProcess:
        name = command[command.index("--client") + 1]
        write_client_summary(directory, name)
        secret = Path(command[command.index("--join-secret-file") + 1])
        spawned.append((name, secret))
        return FakeProcess(name, state, pid=200 + len(spawned))

    async def observe_after_each_poll(_delay: float) -> None:
        if not observed:
            observed.update({name: secret.exists() for name, secret in spawned})
        await asyncio.sleep(0)

    controller, _operator, _bridge, _spawns, _commands = make_controller(
        inputs,
        state=state,
        process_factory=factory,
        sleep=observe_after_each_poll,
    )

    assert run_controller(controller) == 0

    assert observed == {"client-1": False, "client-2": True}
    for _name, secret in spawned:
        assert not secret.exists()


def test_ambiguous_create_with_one_empty_waiting_room_is_aborted_once(
    tmp_path: Path,
) -> None:
    inputs = make_inputs(tmp_path)
    controller, operator, _bridge, _spawns, _commands = make_controller(
        inputs,
        create_error=AmbiguousCreateError("transport outcome unknown"),
        rooms=lambda: [
            _summary(operator.create_calls[0][0].name),
        ],
    )

    assert run_controller(controller) == 1

    assert len(operator.create_calls) == 1
    assert operator.list_calls == 1
    assert operator.abort_calls == ["reconciled-room"]
    sidecar_text = (inputs.run / ROOM_SIDECAR_NAME).read_text(encoding="utf-8")
    sidecar = json.loads(sidecar_text)
    assert sidecar["room_id"] == "reconciled-room"
    assert sidecar["name"] == operator.create_calls[0][0].name
    assert sidecar["status"] == "needs_reconciliation"
    assert SECRET not in sidecar_text
    assert TOKEN not in sidecar_text
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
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
    assert operator.list_calls == 1
    assert operator.abort_calls == ["reconciled-room"]
    sidecar_text = (inputs.run / ROOM_SIDECAR_NAME).read_text(encoding="utf-8")
    sidecar = json.loads(sidecar_text)
    assert sidecar["room_id"] == "reconciled-room"
    assert sidecar["status"] == "needs_reconciliation"
    assert SECRET not in sidecar_text
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"
    assert "could not be confirmed aborted" in status["error"]
    assert "was confirmed aborted" not in status["error"]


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


@pytest.mark.parametrize(
    ("status", "joined"),
    [
        ("training", 0),
        ("waiting", 1),
        ("completed", 0),
        ("failed", 0),
    ],
)
def test_ambiguous_unique_non_abortable_room_keeps_the_sidecar_without_abort(
    tmp_path: Path, status: RoomStatus, joined: int
) -> None:
    inputs = make_inputs(tmp_path)
    controller, operator, _bridge, _spawns, _commands = make_controller(
        inputs,
        create_error=AmbiguousCreateError("transport outcome unknown"),
    )
    operator.rooms = lambda: [
        _summary(operator.create_calls[0][0].name, status=status, joined=joined)
    ]

    assert run_controller(controller) == 1

    assert len(operator.create_calls) == 1
    assert operator.list_calls == 1
    assert operator.abort_calls == []
    sidecar = json.loads((inputs.run / ROOM_SIDECAR_NAME).read_text(encoding="utf-8"))
    assert sidecar["room_id"] == "reconciled-room"
    assert sidecar["status"] == "needs_reconciliation"
    assert SECRET not in json.dumps(sidecar)
    status_record = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status_record["status"] == "failed"
    assert "not an empty waiting room" in status_record["error"]


def test_child_failure_aborts_the_room_and_cleans_up(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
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
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"
    assert "exited with status 7" in status["error"]
    assert TOKEN not in status["error"]
    assert SECRET not in status["error"]


def test_premature_zero_exit_is_not_success(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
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
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"


def test_server_404_fails_without_creating_another_room(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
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
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"
    assert "404" in status["error"]


def test_sigint_aborts_and_writes_interrupted_status(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    state = FakeState()
    stop_once = True

    async def interrupt_sleep(_delay: float) -> None:
        nonlocal stop_once
        if stop_once:
            stop_once = False
            controller.request_stop(signal.SIGINT)
        await asyncio.sleep(0)

    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs,
        state=state,
        steps=[Step(make_progress(joined=("client-1",)), make_result())],
        sleep=interrupt_sleep,
    )

    assert run_controller(controller) == 128 + signal.SIGINT

    assert operator.abort_calls == [ROOM_ID]
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    for spawn in spawns:
        assert not spawn["secret_path"].exists()
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "interrupted"


def test_completed_result_must_contain_every_round(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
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
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"


def test_local_archive_failure_removes_the_success_result(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    inputs = make_inputs(tmp_path)
    controller, operator, _bridge, _spawns, _commands = make_controller(inputs)

    def fail_room_result(_result: RoomResult) -> None:
        raise RoomRunError("room result archive failed")

    monkeypatch.setattr(controller, "_archive_room_result", fail_room_result)

    assert run_controller(controller) == 1

    assert operator.last_weights_calls == 1
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"


@pytest.mark.parametrize(
    "mode",
    ["missing", "malformed", "wrong-status", "zero-samples", "non-finite"],
)
def test_invalid_client_summary_fails_without_success_result(tmp_path: Path, mode: str) -> None:
    inputs = make_inputs(tmp_path)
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
    else:
        options["summary_writer"] = lambda directory, name: write_client_summary(
            directory, name, loss=float("nan")
        )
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
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"


@pytest.mark.parametrize("mismatch", ["samples", "metrics"])
def test_client_summary_must_match_the_server_last_round(tmp_path: Path, mismatch: str) -> None:
    inputs = make_inputs(tmp_path)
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
                loss=0.9 if name == "client-2" else CLIENT_LOSSES[name],
            )

        expected_error = "local metrics do not match"
    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs, summary_writer=summary_writer
    )

    assert run_controller(controller) == 1

    assert operator.last_weights_calls == 1
    assert operator.abort_calls == [ROOM_ID]
    assert not (inputs.run / FEDERATED_CLIENTS_NAME).exists()
    assert not (inputs.run / BEST_RESULT_NAME).exists()
    assert not (inputs.run / LAST_WEIGHTS).exists()
    for spawn in spawns:
        assert not spawn["secret_path"].exists()
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"
    assert expected_error in status["error"]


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
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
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
    controller, operator, _bridge, spawns, _commands = make_controller(
        inputs, last_weights_error=error
    )

    assert run_controller(controller) == 1

    assert len(operator.create_calls) == 1
    assert operator.list_calls == 0
    assert operator.last_weights_calls == 1
    assert operator.abort_calls == [ROOM_ID]
    sidecar = json.loads((inputs.run / ROOM_SIDECAR_NAME).read_text(encoding="utf-8"))
    assert sidecar["room_id"] == ROOM_ID
    assert SECRET not in json.dumps(sidecar)
    for name in (
        BEST_RESULT_NAME,
        FEDERATED_CLIENTS_NAME,
        LAST_WEIGHTS,
        ROOM_RESULT_NAME,
    ):
        assert not (inputs.run / name).exists()
    for spawn in spawns:
        assert not spawn["secret_path"].exists()
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"
    if isinstance(error, OperatorNotFoundError):
        assert "404" in status["error"]


@pytest.mark.parametrize("reason", ["join_timeout", "too_few_updates"])
def test_failed_room_progress_and_result_persist_failure_evidence(
    tmp_path: Path, reason: FailureReason
) -> None:
    inputs = make_inputs(tmp_path)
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
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"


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
    inputs = configure_room(
        make_inputs(tmp_path),
        strategy=strategy,
        parameters=parameters,
        rounds=3,
        local_epochs=2,
    )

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
    assert spec.local_epochs == 2
    rows = [
        json.loads(line)
        for line in (inputs.run / METRICS_NAME).read_text(encoding="utf-8").splitlines()
    ]
    assert [row["epoch"] for row in rows] == [1, 2, 3]


def test_valid_earlystop_native_config_keeps_fixed_round_count(
    tmp_path: Path,
) -> None:
    def add_earlystop(config: dict[str, Any]) -> None:
        config["others"] = [
            {
                "type": "earlystop",
                "name": "early_stop",
                "params": {
                    "enable": True,
                    "patience": 5,
                    "least_epoch": 5,
                    "monitor": "mape",
                    "which_is_better": "less",
                },
            }
        ]

    inputs = configure_room(
        make_inputs(tmp_path),
        rounds=2,
        local_epochs=1,
        mutate_native=add_earlystop,
    )
    controller, operator, _bridge, _spawns, _commands = make_controller(inputs)

    assert run_controller(controller) == 0

    spec, _model = operator.create_calls[0]
    assert spec.rounds == 2
    assert spec.local_epochs == 1
    rows = [
        json.loads(line)
        for line in (inputs.run / METRICS_NAME).read_text(encoding="utf-8").splitlines()
    ]
    assert [row["epoch"] for row in rows] == [1, 2]


def test_duplicate_client_names_fail_before_create(tmp_path: Path) -> None:
    inputs = make_inputs(tmp_path)
    federated = json.loads((inputs.run / "federated.json").read_text(encoding="utf-8"))
    federated["clients"][1]["name"] = federated["clients"][0]["name"]
    (inputs.run / "federated.json").write_text(json.dumps(federated), encoding="utf-8")
    controller, operator, bridge, _spawns, _commands = make_controller(inputs)

    assert run_controller(controller) == 1

    assert bridge.calls == []
    assert operator.create_calls == []
    assert not (inputs.run / ROOM_SIDECAR_NAME).exists()
    status = json.loads((inputs.run / STATUS_NAME).read_text(encoding="utf-8"))
    assert status["status"] == "failed"
    assert "duplicated" in status["error"]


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


def test_default_bridge_writer_invokes_the_existing_adjacent_bridge(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    target = tmp_path / "model.safetensors"
    expected = Path(room_controller.__file__).resolve().parents[2] / "bridge.py"
    captured: dict[str, Any] = {}

    def fake_run(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        captured["command"] = list(command)
        request = json.loads(kwargs["input"])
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
        provider_root=tmp_path / "provider",
        runtime_root=tmp_path / "runtime",
    )

    assert writer._bridge_path == expected
    assert expected.is_file()
    writer(config={"task": "federated"}, target=target, source=None)

    assert captured["command"][1] == str(expected)
    assert Path(captured["command"][1]).is_file()
    assert captured["command"][0] == str(room_controller.sys.executable)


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

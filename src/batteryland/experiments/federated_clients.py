"""Let one client join a federated room with the logical dataset it chooses.

The server owns the room's strategy, rounds, local epochs and expected client
count; it never learns a dataset.  This service turns one join request into the
four files the engine's room controller reads, then exposes the room and its
clients by reading those files back.  No join request, client status or room
state is stored in the platform database.
"""

from __future__ import annotations

import fcntl
import json
import os
import shutil
from collections.abc import Generator
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol, cast

import yaml

from batteryland.common.atomic import publish_file
from batteryland.common.errors import DomainError
from batteryland.common.types import Record
from batteryland.datasets.splits.service import SplitService
from batteryland.experiments.federated_room_files import (
    CLIENT_ROOT_NAME,
    CLIENT_SUMMARY_NAME,
    END_STATES,
    ROOM_STATES,
    ROOM_STATUS_NAME,
    client_final,
    client_rounds,
    client_samples,
    read_client_summary,
    read_room_result,
    room_directory,
    room_rounds,
)
from batteryland.experiments.service import ValidatedExperimentService
from batteryland.experiments.training.runs import TrainingRunService
from batteryland.providers.interface import TrainingProvider

CLIENT_CONTRACT_NAME = "federated.json"
JOIN_REQUEST_NAME = "federated-join.json"
MAX_NAME_LENGTH = 64

CLIENT_STATES = frozenset(
    {"preparing", "joining", "training", "completed", "failed", "interrupted"}
)
_END_STATES = END_STATES


@dataclass(frozen=True, slots=True)
class _Room:
    directory: Path
    status: Record


@dataclass(frozen=True, slots=True)
class _JoinFile:
    name: str
    room: str
    dataset: Record


class RoomResultSource(Protocol):
    """The operator data the managed server offers while a room trains."""

    def room_result(self, room_id: str) -> Record | None: ...


class FederatedClientService:
    """Prepare one client's private run directory and read the room's files back."""

    def __init__(
        self,
        *,
        experiments: ValidatedExperimentService,
        training_runs: TrainingRunService,
        splits: SplitService,
        provider: TrainingProvider,
        server: RoomResultSource | None = None,
    ) -> None:
        self.experiments = experiments
        self.training_runs = training_runs
        self.splits = splits
        self.provider = provider
        self.server = server

    # ---- joining ----

    def join(self, experiment_id: str, name: str, split_id: str, split_version: int) -> Record:
        """Write one client directory and its join request last."""
        self._require_federated(experiment_id)
        room = self._started_room(experiment_id)
        self._require_waiting(room.status)
        label = _plain_name(name)
        root = _clients_root(room.directory)
        with _exclusive(root):
            _ensure_root(root)
            requests = _join_requests(root)
            if any(request.name == label for request in requests):
                raise DomainError("conflict", "客户端名称已被占用")
            occupancy = [
                request for request in requests if _same_room(request.room, room.directory)
            ]
            expected = _integer(room.status.get("expected_clients"))
            if expected <= 0:
                raise DomainError("conflict", "联邦房间还没有确定客户端数量")
            if len(occupancy) >= expected:
                raise DomainError("conflict", "客户端已满")
            binding = self.splits.execution_binding(split_id, split_version)
            split = cast(Record, binding["provider_split"])
            dataset = split.get("dataset")
            if not isinstance(dataset, str) or not dataset.strip():
                raise DomainError("invalid_input", "数据集名称无效")
            room_config = _read_room_config(room.directory)
            client_config = _with_dataset(room_config, dataset)
            decision = self.provider.evaluate(client_config, split)
            if not decision.supported:
                raise DomainError(
                    "unsupported_capability",
                    "所选数据集无法用于该联邦实验的数据工厂",
                    details={"limitations": list(decision.limitations)},
                )
            resources = self.training_runs.client_resources(binding, experiment_id, client_config)
            directory = root / label
            if directory.exists() or directory.is_symlink():
                raise DomainError("conflict", "客户端名称已被占用")
            directory.mkdir(mode=0o700)
            try:
                prepared = self.provider.prepare_federated_client(
                    {
                        "experiment_id": experiment_id,
                        "room_directory": str(room.directory),
                        "client_directory": str(directory),
                        "resources": resources,
                    }
                )
                environment = _data_environment(prepared)
                split_path = directory / "split.json"
                if split_path.is_symlink() or not split_path.is_file():
                    raise DomainError(
                        "integration_precondition_failed",
                        "联邦客户端的数据集文件不可用",
                    )
                contract = {
                    "version": 1,
                    "client": {"name": label, "split_file": str(split_path)},
                }
                publish_file(
                    directory / CLIENT_CONTRACT_NAME,
                    json.dumps(contract, ensure_ascii=False, allow_nan=False).encode(),
                )
                request_document = {
                    "name": label,
                    "room": str(room.directory),
                    "dataset": {
                        "id": split_id,
                        "version": split_version,
                        "name": dataset,
                    },
                    "environment": environment,
                }
                publish_file(
                    directory / JOIN_REQUEST_NAME,
                    json.dumps(request_document, ensure_ascii=False, allow_nan=False).encode(),
                )
            except BaseException:
                shutil.rmtree(directory, ignore_errors=True)
                raise
        return {
            "name": label,
            "dataset": {"id": split_id, "version": split_version, "name": dataset},
            "status": "preparing",
            "detail": None,
        }

    # ---- reading ----

    def status(self, experiment_id: str) -> Record:
        """Return the room, its metrics rows and its clients."""
        value = self.experiments.get(experiment_id)
        if value.get("federated") is None:
            raise DomainError("conflict", "该实验不是联邦实验")
        directory = self._room_directory(experiment_id)
        if directory is None:
            return {
                "room": None,
                "join_allowed": False,
                "join_blocked_reason": "实验尚未启动",
                "rounds": [],
                "clients": [],
            }
        status = _read_status(directory)
        room = _room_state(status, value)
        root = directory.parent / CLIENT_ROOT_NAME
        requests = _join_requests(root)
        started = set(_strings((status or {}).get("clients")))
        result = self._result(room, directory)
        clients: list[Record] = []
        for request in requests:
            if not _same_room(request.room, directory):
                continue
            client = _client_state(request, root / request.name, room, started)
            summary = read_client_summary(root / request.name)
            rounds = client_rounds(request.name, result, summary)
            client["samples"] = client_samples(rounds)
            client["final"] = client_final(summary)
            client["rounds"] = rounds
            clients.append(client)
        allowed, reason = _join_policy(room, status, len(clients))
        return {
            "room": room,
            "join_allowed": allowed,
            "join_blocked_reason": reason,
            "rounds": room_rounds(result),
            "clients": clients,
        }

    def _result(self, room: Record | None, directory: Path) -> Record | None:
        """Prefer the archived result; while running, ask the managed server."""
        if room is None:
            return None
        phase = room["status"]
        archived = read_room_result(directory)
        if phase in _END_STATES:
            return archived
        if phase not in {"waiting", "training"}:
            return None
        if archived is not None:
            return archived
        room_id = room.get("id")
        if not isinstance(room_id, str) or not room_id or self.server is None:
            return None
        try:
            value = self.server.room_result(room_id)
        except Exception:
            return None
        return value if isinstance(value, dict) else None

    # ---- room and files ----

    def _require_federated(self, experiment_id: str) -> None:
        value = self.experiments.get(experiment_id)
        if value.get("federated") is None:
            raise DomainError("conflict", "该实验不是联邦实验")

    def _started_room(self, experiment_id: str) -> _Room:
        directory = self._room_directory(experiment_id)
        if directory is None:
            raise DomainError("conflict", "实验尚未启动")
        status = _read_status(directory)
        if status is None:
            raise DomainError("conflict", "房间控制器尚未写出状态")
        return _Room(directory=directory, status=status)

    def _room_directory(self, experiment_id: str) -> Path | None:
        return room_directory(self.training_runs, experiment_id)

    @staticmethod
    def _require_waiting(status: Record) -> None:
        state = status.get("status")
        phase = status.get("phase")
        if state == "running" and phase == "waiting":
            return
        if state == "failed" or phase == "failed":
            error = status.get("error")
            detail = error.strip() if isinstance(error, str) and error.strip() else "未知原因"
            raise DomainError("conflict", f"联邦房间运行失败：{detail}")
        if state == "interrupted" or phase == "interrupted":
            raise DomainError("conflict", "联邦房间运行已中断")
        if phase == "creating":
            raise DomainError("conflict", "房间正在创建，请稍候")
        if phase == "training":
            raise DomainError("conflict", "联邦训练已开始")
        if state == "completed" or phase == "completed":
            raise DomainError("conflict", "联邦实验已结束")
        raise DomainError("conflict", "联邦房间当前不接受加入")


# ---- names and streams ----


def _plain_name(value: object) -> str:
    if not isinstance(value, str):
        raise DomainError("invalid_input", "客户端名称必须是字符串")
    if (
        not value
        or len(value) > MAX_NAME_LENGTH
        or value != value.strip()
        or "\x00" in value
        or "/" in value
        or "\\" in value
        or value in {".", ".."}
        or not value.isprintable()
    ):
        raise DomainError(
            "invalid_input",
            f"客户端名称必须是 1 到 {MAX_NAME_LENGTH} 个可打印字符，且不能包含 /、\\ 或 NUL",
        )
    return value


def _integer(value: object) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        return 0
    return value


def _strings(value: object) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, str)]


def _clients_root(directory: Path) -> Path:
    return directory.parent / CLIENT_ROOT_NAME


def _ensure_root(root: Path) -> None:
    root.parent.mkdir(parents=True, exist_ok=True)
    if root.is_symlink():
        raise DomainError("conflict", "联邦客户端目录不安全")
    if not root.exists():
        root.mkdir(mode=0o700)
    if not root.is_dir():
        raise DomainError("conflict", "联邦客户端目录不安全")


@contextmanager
def _exclusive(root: Path) -> Generator[None]:
    """Serialize joins for one clients root without adding an entry it scans."""
    path = root.parent / f".{root.name}.lock"
    try:
        descriptor = os.open(path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    except OSError:
        raise DomainError("conflict", "联邦客户端目录的锁不可用") from None
    with os.fdopen(descriptor, "r+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)


# ---- file readers ----


def _read_json(path: Path) -> object | None:
    if path.is_symlink() or not path.is_file():
        return None
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except OSError, ValueError:
        return None


def _read_room_config(directory: Path) -> Record:
    path = directory / "config.yaml"
    if path.is_symlink() or not path.is_file():
        raise DomainError("conflict", "联邦房间配置不可用")
    try:
        value = yaml.safe_load(path.read_text(encoding="utf-8"))
    except OSError, yaml.YAMLError:
        value = None
    if not isinstance(value, dict):
        raise DomainError("conflict", "联邦房间配置不可用")
    return value


def _with_dataset(config: Record, dataset: str) -> Record:
    client = deepcopy(config)
    raw = client.get("datafactory")
    if isinstance(raw, list):
        if len(raw) != 1:
            raise DomainError("invalid_input", "联邦实验必须只声明一个数据工厂")
        raw = raw[0]
    if not isinstance(raw, dict) or not isinstance(raw.get("type"), str):
        raise DomainError("invalid_input", "联邦实验缺少数据工厂")
    parameters = raw.get("params")
    if parameters is None:
        parameters = {}
    if not isinstance(parameters, dict):
        raise DomainError("invalid_input", "数据工厂参数必须是对象")
    parameters["dataset"] = dataset
    raw["params"] = parameters
    return client


def _data_environment(prepared: object) -> dict[str, str]:
    if not isinstance(prepared, dict):
        raise DomainError("integration_precondition_failed", "联邦客户端的数据环境无效")
    environment = prepared.get("environment")
    if not isinstance(environment, dict) or any(
        not isinstance(key, str) or not isinstance(value, str) for key, value in environment.items()
    ):
        raise DomainError("integration_precondition_failed", "联邦客户端的数据环境无效")
    return dict(environment)


def _join_requests(root: Path) -> list[_JoinFile]:
    if not root.exists():
        return []
    if root.is_symlink() or not root.is_dir():
        raise DomainError("conflict", "联邦客户端目录不安全")
    requests: list[_JoinFile] = []
    try:
        entries = sorted(root.iterdir(), key=lambda item: item.name)
    except OSError:
        raise DomainError("conflict", "联邦客户端目录无法读取") from None
    for directory in entries:
        if directory.is_symlink() or not directory.is_dir():
            raise DomainError("conflict", "联邦客户端目录包含无法识别的内容")
        raw = _read_json(directory / JOIN_REQUEST_NAME)
        if raw is None:
            continue
        if not isinstance(raw, dict):
            raise DomainError("conflict", "联邦加入请求无效")
        name = raw.get("name")
        room = raw.get("room")
        dataset = raw.get("dataset")
        if not isinstance(name, str) or not isinstance(room, str) or not isinstance(dataset, dict):
            raise DomainError("conflict", "联邦加入请求无效")
        requests.append(_JoinFile(name=name, room=room, dataset=dataset))
    return requests


def _same_room(value: str, directory: Path) -> bool:
    try:
        requested = Path(value).expanduser()
        return requested.is_absolute() and requested.resolve() == directory
    except OSError, ValueError:
        return False


def _read_status(directory: Path) -> Record | None:
    raw = _read_json(directory / ROOM_STATUS_NAME)
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise DomainError("conflict", "联邦房间状态无法读取")
    return raw


# ---- response shapes ----


def _room_state(status: Record | None, experiment: Record) -> Record | None:
    if status is None:
        return None
    phase = status.get("phase")
    if phase not in ROOM_STATES:
        declared = status.get("status")
        phase = declared if declared in ROOM_STATES else "creating"
    error = status.get("error")
    room_id = status.get("room_id")
    settings = experiment.get("federated")
    settings = settings if isinstance(settings, dict) else {}
    strategy = settings.get("strategy")
    strategy = strategy if isinstance(strategy, dict) else {}
    parameters = strategy.get("parameters")
    name = strategy.get("name")
    return {
        "id": room_id if isinstance(room_id, str) and room_id else None,
        "name": experiment["name"],
        "status": phase,
        "strategy": {
            "name": name if isinstance(name, str) else "",
            "parameters": parameters if isinstance(parameters, dict) else {},
        },
        "local_epochs": _integer(settings.get("local_epochs")),
        "joined": _integer(status.get("joined")),
        "expected_clients": _integer(status.get("expected_clients")),
        "rounds": _integer(status.get("rounds")),
        "completed_rounds": _integer(status.get("completed_rounds")),
        "error": error if isinstance(error, str) and error else None,
    }


def _client_state(
    request: _JoinFile,
    directory: Path,
    room: Record | None,
    started: set[str],
) -> Record:
    name = request.name
    if room is None:
        state = "preparing"
    else:
        phase = room["status"]
        if phase == "waiting":
            state = "joining" if name in started else "preparing"
        elif phase == "training":
            state = "training" if name in started else "preparing"
        elif phase in _END_STATES:
            state = _own_state(directory) or phase
        else:
            state = "preparing"
    return {
        "name": name,
        "dataset": _dataset_record(request.dataset),
        "status": state,
        "detail": _failure_detail(directory),
    }


def _dataset_record(value: Record) -> Record:
    return {
        "id": value.get("id") if isinstance(value.get("id"), str) else "",
        "version": _integer(value.get("version")),
        "name": value.get("name") if isinstance(value.get("name"), str) else "",
    }


def _own_state(directory: Path) -> str | None:
    raw = _read_json(directory / ROOM_STATUS_NAME)
    if not isinstance(raw, dict):
        return None
    value = raw.get("status")
    return value if value in _END_STATES else None


def _failure_detail(directory: Path) -> str | None:
    summary = _read_json(directory / CLIENT_SUMMARY_NAME)
    if isinstance(summary, dict):
        detail = summary.get("detail")
        if isinstance(detail, str) and detail.strip():
            return detail.strip()
    status = _read_json(directory / ROOM_STATUS_NAME)
    if isinstance(status, dict):
        error = status.get("error")
        if isinstance(error, str) and error.strip():
            return error.strip()
    return None


def _join_policy(
    room: Record | None,
    status: Record | None,
    clients: int,
) -> tuple[bool, str | None]:
    if room is None:
        if status is None:
            return False, "房间正在创建，请稍候"
        return False, "实验尚未启动"
    phase = room["status"]
    if phase == "waiting":
        if clients < room["expected_clients"]:
            return True, None
        return False, "客户端已满"
    if phase == "creating":
        return False, "房间正在创建，请稍候"
    if phase == "training":
        return False, "联邦训练已开始"
    if phase == "completed":
        return False, "联邦实验已结束"
    if phase == "failed":
        error = room.get("error")
        detail = error if isinstance(error, str) and error else "未知原因"
        return False, f"联邦房间运行失败：{detail}"
    if phase == "interrupted":
        return False, "联邦房间运行已中断"
    return False, "联邦实验已结束"


__all__ = [
    "CLIENT_CONTRACT_NAME",
    "CLIENT_ROOT_NAME",
    "CLIENT_STATES",
    "CLIENT_SUMMARY_NAME",
    "FederatedClientService",
    "JOIN_REQUEST_NAME",
    "MAX_NAME_LENGTH",
    "ROOM_STATES",
    "ROOM_STATUS_NAME",
    "RoomResultSource",
]

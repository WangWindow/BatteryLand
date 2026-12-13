"""Client library tests against a scripted server (no room implementation).

The scripted server speaks the client-facing wire protocol with
``httpx.MockTransport``: join, task, model and upload.  It hands out one
training permit at a time, so the three workers take turns, and it never
aggregates anything.  This keeps the test about the client loop, the strategy
halves and the codec rather than about a server implementation.
"""

from __future__ import annotations

import asyncio
import json
from email.parser import BytesParser
from email.policy import default
from urllib.parse import parse_qs, urlparse

import httpx
import numpy as np
import pytest

from batteryland_federated.client.session import (
    AuthenticationError,
    FederatedSession,
    ModelMismatchError,
    SessionOutcome,
)
from batteryland_federated.contract import LocalTrainingResult, Parameters
from batteryland_federated.parameters import decode, encode, encode_context, non_finite
from batteryland_federated.protocol import ERRORS
from batteryland_federated.signature import differences, signature

SECRET = "room-secret"
BASE_URL = "http://federated.test"
ROOM_ID = "room-1"
MODEL_SIGNATURE = {
    "w": {"shape": [1], "dtype": "float32"},
    "b": {"shape": [1], "dtype": "float32"},
}


def _success(data: object, status: int = 200) -> httpx.Response:
    return httpx.Response(
        status,
        json={"code": 0, "message": "ok", "data": data},
    )


def _error(status: int, symbol: str, message: str, details: object = None) -> httpx.Response:
    code = ERRORS[symbol][0]
    return httpx.Response(
        status,
        json={
            "code": code,
            "message": message,
            "data": {"error": symbol, "details": details},
        },
    )


def _multipart(request: httpx.Request) -> dict[str, bytes]:
    content_type = request.headers.get("content-type", "")
    raw = (
        b"Content-Type: "
        + content_type.encode("ascii")
        + b"\r\nMIME-Version: 1.0\r\n\r\n"
        + request.content
    )
    message = BytesParser(policy=default).parsebytes(raw)
    parts: dict[str, bytes] = {}
    for part in message.iter_parts():
        name = part.get_param("name", header="content-disposition")
        if not isinstance(name, str):
            continue
        parts[name] = part.get_payload(decode=True) or b""
    return parts


def _scalar(value: object) -> float:
    detach = getattr(value, "detach", None)
    if callable(detach):
        value = detach()
    cpu = getattr(value, "cpu", None)
    if callable(cpu):
        value = cpu()
    return float(np.asarray(value).reshape(-1)[0])


class ScriptedServer:
    """A minimal, deterministic server for the client run loop."""

    def __init__(
        self,
        *,
        rounds: int = 2,
        strategy: str = "fedavg",
        parameters: dict[str, object] | None = None,
        expected_clients: int = 3,
        reject_uploads: int = 0,
        fail_after_join: bool = False,
        reject_tokens: bool = False,
        expected_signature: dict[str, object] | None = None,
        fail_final_download: bool = False,
    ) -> None:
        self.rounds = rounds
        self.strategy = strategy
        self.parameters = dict(parameters or {})
        self.expected_clients = expected_clients
        self.reject_uploads = reject_uploads
        self.fail_after_join = fail_after_join
        self.reject_tokens = reject_tokens
        self.expected_signature = expected_signature or MODEL_SIGNATURE
        self.fail_final_download = fail_final_download
        self.tokens: dict[str, str] = {}
        self.joined: dict[str, str] = {}
        self.round = 1
        self.active: str | None = None
        self.round_uploads: set[str] = set()
        self.uploads: list[dict[str, object]] = []
        self.upload_attempts = 0
        self.training_order: dict[int, list[str]] = {}
        self.model_versions: list[int] = []

    # ---- request dispatch ----

    def handle(self, request: httpx.Request) -> httpx.Response:
        parsed = urlparse(str(request.url))
        path = parsed.path
        if request.method == "POST" and path == f"/api/v1/rooms/{ROOM_ID}/join":
            return self._join(request)
        if request.method == "GET" and path == f"/api/v1/rooms/{ROOM_ID}/task":
            return self._task(request, parse_qs(parsed.query))
        if request.method == "GET" and path == f"/api/v1/rooms/{ROOM_ID}/model":
            return self._model(request, parse_qs(parsed.query))
        if (
            request.method == "PUT"
            and path.startswith(f"/api/v1/rooms/{ROOM_ID}/rounds/")
            and path.endswith("/update")
        ):
            return self._update(request)
        return _error(404, "not_found", "未知路径")

    def _client(self, request: httpx.Request) -> str | None:
        header = request.headers.get("authorization", "")
        scheme, _, token = header.partition(" ")
        if scheme.casefold() != "bearer" or not token:
            return None
        return self.tokens.get(token)

    def _join(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        if body.get("join_secret") != SECRET:
            return _error(401, "unauthorized", "加入密钥不正确")
        name = body["client_name"]
        if name in self.joined:
            return _error(409, "conflict", "客户端名称已被占用")
        candidate = body.get("signature")
        problems = differences(self.expected_signature, candidate)
        if problems:
            return _error(
                409,
                "model_mismatch",
                "客户端模型与服务端参考模型不一致",
                {"differences": problems},
            )
        token = f"token-{name}"
        self.joined[name] = token
        self.tokens[token] = name
        return _success(
            {
                "client_id": f"client-{len(self.joined)}",
                "client_token": token,
                "rounds": self.rounds,
                "local_epochs": 1,
                "strategy": {"name": self.strategy, "parameters": self.parameters},
                "poll_seconds": 0.01,
            },
            201,
        )

    def _task(self, request: httpx.Request, query: dict[str, list[str]]) -> httpx.Response:
        name = self._client(request)
        if name is None or self.reject_tokens:
            return _error(401, "unauthorized", "客户端令牌无效")
        assert "wait_seconds" in query
        if self.fail_after_join:
            return _success(
                {
                    "status": "failed",
                    "reason": "join_timeout",
                    "detail": "等待客户端加入超时",
                }
            )
        if len(self.joined) < self.expected_clients:
            return _success({"status": "waiting"})
        if self.round > self.rounds:
            return _success({"status": "completed", "best_round": 1})
        if name in self.round_uploads:
            return _success({"status": "waiting"})
        if self.active is None:
            self.active = name
            self.training_order.setdefault(self.round, []).append(name)
            return _success(self._train_payload())
        return _success({"status": "waiting"})

    def _train_payload(self) -> dict[str, object]:
        context: dict[str, object] = {"tensors": "", "values": {}}
        if self.strategy == "scaffold":
            zeros = {
                "w": np.zeros(1, dtype=np.float32),
                "b": np.zeros(1, dtype=np.float32),
            }
            context = encode_context({"server_control": zeros, "client_control": zeros})
        return {
            "status": "train",
            "round": self.round,
            "model_version": self.round - 1,
            "local_epochs": 1,
            "remaining_seconds": 5.0,
            "context": context,
        }

    def _model(self, request: httpx.Request, query: dict[str, list[str]]) -> httpx.Response:
        if self._client(request) is None:
            return _error(401, "unauthorized", "客户端令牌无效")
        version = int(query["version"][0])
        self.model_versions.append(version)
        if self.fail_final_download and version == self.rounds:
            return _error(500, "internal", "最终模型不可用")
        data = encode(
            {
                "w": np.array([version], dtype=np.float32),
                "b": np.array([0.0], dtype=np.float32),
            }
        )
        return httpx.Response(
            200,
            content=data,
            headers={"content-type": "application/octet-stream"},
        )

    def _update(self, request: httpx.Request) -> httpx.Response:
        name = self._client(request)
        if name is None:
            return _error(401, "unauthorized", "客户端令牌无效")
        round_number = int(urlparse(str(request.url)).path.split("/")[-2])
        if round_number != self.round or self.active != name:
            return _error(409, "conflict", "该轮次已经关闭")
        parts = _multipart(request)
        meta = json.loads(parts["meta"])
        parameters = decode(parts["weights"])
        problems = differences(MODEL_SIGNATURE, signature(parameters))
        if problems:
            return _error(
                409,
                "model_mismatch",
                "客户端模型与服务端参考模型不一致",
                {"differences": problems},
            )
        if non_finite(parameters):
            return _error(422, "invalid_update", "客户端更新包含非有限值")
        if meta["samples"] <= 0:
            return _error(422, "invalid_update", "客户端样本数必须为正")
        self.upload_attempts += 1
        self.active = None
        if self.reject_uploads > 0:
            self.reject_uploads -= 1
            return _error(422, "invalid_update", "服务端拒绝了这次更新")
        self.uploads.append(
            {
                "client": name,
                "round": round_number,
                "samples": meta["samples"],
                "metrics": meta["metrics"],
                "context": meta["context"],
            }
        )
        self.round_uploads.add(name)
        if len(self.round_uploads) == self.expected_clients:
            self.round_uploads.clear()
            self.round += 1
        return _success({"accepted": True, "round": round_number})


class LinearWorker:
    """A tiny linear-regression worker with its own numpy dataset."""

    def __init__(self, name: str, x: list[float], y: list[float]) -> None:
        self.name = name
        self.x = np.asarray(x, dtype=np.float64)
        self.y = np.asarray(y, dtype=np.float64)
        self.local_learning_rate = 0.05
        self.global_parameters: Parameters = {}

    def signature(self) -> dict[str, object]:
        return signature(
            {
                "w": np.zeros(1, dtype=np.float32),
                "b": np.zeros(1, dtype=np.float32),
            }
        )

    def start_round(self, global_parameters: Parameters) -> None:
        self.global_parameters = dict(global_parameters)

    def _loss(self, weight: float, bias: float, objective) -> float:
        prediction = weight * self.x + bias
        loss = np.asarray(((prediction - self.y) ** 2).mean())
        if objective is not None:
            loss = objective(
                {
                    "w": np.array([weight], dtype=np.float32),
                    "b": np.array([bias], dtype=np.float32),
                },
                self.global_parameters,
                loss,
            )
        return _scalar(loss)

    def train(self, objective, local_epochs: int) -> LocalTrainingResult:
        weight = _scalar(self.global_parameters["w"])
        bias = _scalar(self.global_parameters["b"])
        epsilon = 1e-3
        loss = 0.0
        for _ in range(local_epochs):
            loss = self._loss(weight, bias, objective)
            gradient_weight = (
                self._loss(weight + epsilon, bias, objective)
                - self._loss(weight - epsilon, bias, objective)
            ) / (2 * epsilon)
            gradient_bias = (
                self._loss(weight, bias + epsilon, objective)
                - self._loss(weight, bias - epsilon, objective)
            ) / (2 * epsilon)
            weight -= self.local_learning_rate * gradient_weight
            bias -= self.local_learning_rate * gradient_bias
        return LocalTrainingResult(
            parameters={
                "w": np.array([weight], dtype=np.float32),
                "b": np.array([bias], dtype=np.float32),
            },
            samples=len(self.x),
            metrics={"loss": loss},
        )


class FinalWorker(LinearWorker):
    """A worker that reports prefixed validation metrics and a final evaluation."""

    def __init__(self, *args, **kwargs) -> None:
        super().__init__(*args, **kwargs)
        self.final_parameters: dict[str, object] | None = None

    def train(self, objective, local_epochs: int) -> LocalTrainingResult:
        result = super().train(objective, local_epochs)
        metrics = {
            **result.metrics,
            "val_mape": 0.1,
            "test_mape": 0.2,
        }
        return LocalTrainingResult(
            parameters=result.parameters,
            samples=result.samples,
            metrics=metrics,
        )

    def final_eval(self, parameters: Parameters) -> dict[str, float]:
        self.final_parameters = dict(parameters)
        return {"val_mape": 0.05, "test_mape": 0.15}


def _workers() -> list[LinearWorker]:
    return [
        LinearWorker("site-a", [0.0, 1.0, 2.0], [0.1, 1.1, 2.1]),
        LinearWorker("site-b", [-1.0, 0.0, 1.0], [1.0, 0.2, -0.6]),
        LinearWorker("site-c", [2.0, 3.0, 4.0], [-0.5, 0.5, 1.5]),
    ]


def _sessions(
    server: ScriptedServer,
    workers: list[LinearWorker],
    *,
    secret: str = SECRET,
) -> list[FederatedSession]:
    transport = httpx.MockTransport(server.handle)
    return [
        FederatedSession(
            base_url=BASE_URL,
            room_id=ROOM_ID,
            join_secret=secret,
            worker=worker,
            transport=transport,
            poll_seconds=0.01,
        )
        for worker in workers
    ]


def test_two_rounds_with_three_different_workers() -> None:
    async def scenario() -> SessionOutcome:
        server = ScriptedServer(rounds=2)
        sessions = _sessions(server, _workers())

        outcomes = await asyncio.gather(*(session.run() for session in sessions))

        assert [outcome.status for outcome in outcomes] == ["completed"] * 3
        assert [outcome.best_round for outcome in outcomes] == [1, 1, 1]
        assert len(server.uploads) == 6
        assert {item["client"] for item in server.uploads} == {"site-a", "site-b", "site-c"}
        assert {item["samples"] for item in server.uploads} == {3}
        assert {
            round_number: len(names) for round_number, names in server.training_order.items()
        } == {
            1: 3,
            2: 3,
        }
        assert set(server.training_order[1]) == {"site-a", "site-b", "site-c"}
        assert set(server.training_order[2]) == {"site-a", "site-b", "site-c"}
        return outcomes[0]

    outcome = asyncio.run(scenario())
    assert outcome.status == "completed"
    assert outcome.best_round == 1
    assert [record.round for record in outcome.rounds] == [1, 2]
    assert all(record.samples == 3 and "loss" in record.metrics for record in outcome.rounds)
    assert all(record.seconds >= 0 for record in outcome.rounds)


def test_upload_carries_loss_and_prefixed_evaluation_metrics() -> None:
    server = ScriptedServer(rounds=1, expected_clients=1)
    worker = FinalWorker("site-a", [0.0, 1.0, 2.0], [0.1, 1.1, 2.1])
    session = FederatedSession(
        base_url=BASE_URL,
        room_id=ROOM_ID,
        join_secret=SECRET,
        worker=worker,
        transport=httpx.MockTransport(server.handle),
        poll_seconds=0.01,
    )

    outcome = asyncio.run(session.run())

    assert outcome.status == "completed"
    [upload] = server.uploads
    assert set(upload["metrics"]) == {"loss", "val_mape", "test_mape"}
    assert outcome.final_round == 1
    assert outcome.final_metrics == {"val_mape": 0.05, "test_mape": 0.15}
    assert server.model_versions[-1] == 1
    assert worker.final_parameters is not None
    assert _scalar(worker.final_parameters["w"]) == 1.0


def test_final_evaluation_is_requested_after_completion() -> None:
    server = ScriptedServer(rounds=2, expected_clients=1)
    worker = FinalWorker("site-a", [0.0, 1.0, 2.0], [0.1, 1.1, 2.1])
    session = FederatedSession(
        base_url=BASE_URL,
        room_id=ROOM_ID,
        join_secret=SECRET,
        worker=worker,
        transport=httpx.MockTransport(server.handle),
        poll_seconds=0.01,
    )

    outcome = asyncio.run(session.run())

    assert outcome.status == "completed"
    assert outcome.final_round == 2
    assert server.model_versions[-1] == 2
    assert _scalar(worker.final_parameters["w"]) == 2.0


def test_failing_final_download_leaves_the_session_completed() -> None:
    server = ScriptedServer(rounds=1, expected_clients=1, fail_final_download=True)
    worker = FinalWorker("site-a", [0.0, 1.0, 2.0], [0.1, 1.1, 2.1])
    session = FederatedSession(
        base_url=BASE_URL,
        room_id=ROOM_ID,
        join_secret=SECRET,
        worker=worker,
        transport=httpx.MockTransport(server.handle),
        poll_seconds=0.01,
    )

    outcome = asyncio.run(session.run())

    assert outcome.status == "completed"
    assert outcome.final_round is None
    assert outcome.final_metrics is None
    assert outcome.detail


def test_client_does_not_send_room_tokens_through_environment_proxy(monkeypatch) -> None:
    original = httpx.AsyncClient
    trust_values: list[bool | None] = []

    def create_client(*args, **kwargs):
        trust_values.append(kwargs.get("trust_env"))
        return original(*args, **kwargs)

    monkeypatch.setenv("HTTP_PROXY", "http://127.0.0.1:1")
    monkeypatch.setenv("ALL_PROXY", "http://127.0.0.1:1")
    monkeypatch.setattr(httpx, "AsyncClient", create_client)
    server = ScriptedServer(rounds=1, expected_clients=1)
    outcome = asyncio.run(_sessions(server, _workers()[:1])[0].run())
    assert outcome.status == "completed"
    assert trust_values == [False]


def test_round_callback_receives_each_accepted_upload() -> None:
    async def scenario() -> tuple[SessionOutcome, list[int]]:
        server = ScriptedServer(rounds=2, expected_clients=1)
        seen: list[int] = []
        session = FederatedSession(
            base_url=BASE_URL,
            room_id=ROOM_ID,
            join_secret=SECRET,
            worker=_workers()[0],
            transport=httpx.MockTransport(server.handle),
            poll_seconds=0.01,
            on_round=lambda record: seen.append(record.round),
        )
        return await session.run(), seen

    outcome, seen = asyncio.run(scenario())

    assert outcome.status == "completed"
    assert seen == [1, 2]
    assert [record.round for record in outcome.rounds] == seen


def test_two_rounds_with_scaffold_exchange_a_client_context() -> None:
    async def scenario() -> list[SessionOutcome]:
        server = ScriptedServer(
            rounds=2,
            strategy="scaffold",
            parameters={"scaffold_server_lr": 1.0},
        )
        return await asyncio.gather(*(session.run() for session in _sessions(server, _workers())))

    outcomes = asyncio.run(scenario())

    assert [outcome.status for outcome in outcomes] == ["completed"] * 3


def test_failed_ending_is_returned_without_raising() -> None:
    server = ScriptedServer(expected_clients=1, fail_after_join=True)
    sessions = _sessions(server, _workers()[:1])

    outcome = asyncio.run(sessions[0].run())

    assert outcome.status == "failed"
    assert outcome.failure == "join_timeout"
    assert outcome.detail == "等待客户端加入超时"


def test_rejected_upload_is_retried_and_then_completes() -> None:
    async def scenario() -> tuple[SessionOutcome, ScriptedServer]:
        server = ScriptedServer(rounds=1, expected_clients=1, reject_uploads=1)
        session = _sessions(server, _workers()[:1])[0]
        return await session.run(), server

    outcome, server = asyncio.run(scenario())

    assert outcome.status == "completed"
    assert server.upload_attempts == 2
    assert len(server.uploads) == 1


def test_wrong_join_secret_is_an_authentication_error() -> None:
    server = ScriptedServer(expected_clients=1)
    session = _sessions(server, _workers()[:1], secret="wrong")[0]

    with pytest.raises(AuthenticationError) as captured:
        asyncio.run(session.run())

    assert captured.value.symbol == "unauthorized"
    assert captured.value.status_code == 401


def test_refused_client_token_is_an_authentication_error() -> None:
    server = ScriptedServer(expected_clients=1, reject_tokens=True)
    session = _sessions(server, _workers()[:1])[0]

    with pytest.raises(AuthenticationError):
        asyncio.run(session.run())


def test_signature_mismatch_at_join_is_a_typed_error() -> None:
    server = ScriptedServer(
        expected_clients=1,
        expected_signature={
            "w": {"shape": [2], "dtype": "float32"},
            "b": {"shape": [1], "dtype": "float32"},
        },
    )
    session = _sessions(server, _workers()[:1])[0]

    with pytest.raises(ModelMismatchError) as captured:
        asyncio.run(session.run())

    assert "形状不一致" in " ".join(captured.value.details["differences"])

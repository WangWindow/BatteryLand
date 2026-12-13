"""The federated client library and its run loop.

A session joins a server room, then repeatedly asks for a task.  On ``train`` it
downloads the round's global model, asks the worker to load it, lets the client
half of the strategy prepare an objective, trains locally in a thread, lets the
strategy turn the result into an update, and uploads the update.  It keeps
polling until the room reports ``completed`` or ``failed``.

The HTTP transport is injectable so tests run the whole loop against scripted
responses without a server.  The worker is the only part that knows datasets,
models and devices:

* ``name``
* ``signature()`` -> the model signature sent at join
* ``start_round(global_parameters)`` -> load the downloaded model
* ``train(objective, local_epochs)`` -> :class:`LocalTrainingResult`
* optional ``local_learning_rate`` for algorithms that need it (SCAFFOLD)
* optional ``final_eval(parameters)`` -> the completed model's local metrics

Every accepted round is kept in :attr:`FederatedSession.rounds` and returned in
the outcome, so a caller can log progress or write a local summary without
re-implementing the loop.  When the room completes and the worker offers
``final_eval``, the session downloads the final model version and records its
local evaluation in :attr:`SessionOutcome.final_metrics`; a failure there is
kept as the outcome's detail and never turns a completed room into a failure.
"""

from __future__ import annotations

import asyncio
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any, Literal, Protocol, TypeVar, runtime_checkable

import httpx
from pydantic import ValidationError

from batteryland_federated.contract import (
    LocalObjective,
    LocalTrainingResult,
    Parameters,
    Record,
)
from batteryland_federated.parameters import decode, decode_context, encode, encode_context
from batteryland_federated.protocol import (
    Envelope,
    ErrorEnvelope,
    JoinRequest,
    JoinResponse,
    StrictModel,
    TaskCompleted,
    TaskFailed,
    TaskTrain,
    TaskWaiting,
    UpdateMeta,
    UpdateResponse,
)
from batteryland_federated.strategies.registry import create_strategy

_DEFAULT_TIMEOUT = 60.0
_RETRYABLE_SYMBOLS = frozenset({"invalid_update", "conflict"})

_Model = TypeVar("_Model", bound=StrictModel)


class FederatedClientError(Exception):
    """Base error for a refused request or an invalid server response."""

    def __init__(
        self,
        message: str,
        *,
        status_code: int | None = None,
        symbol: str | None = None,
        code: int | None = None,
        details: Any = None,
    ) -> None:
        self.status_code = status_code
        self.symbol = symbol
        self.code = code
        self.details = details
        super().__init__(message)


class AuthenticationError(FederatedClientError):
    """The join secret or the client token was refused."""


class ModelMismatchError(FederatedClientError):
    """The server rejected the client's model structure."""


class UpdateRejectedError(FederatedClientError):
    """The server rejected one uploaded update."""


class ConflictError(FederatedClientError):
    """The room moved to another state before the request was accepted."""


@runtime_checkable
class RoundWorker(Protocol):
    """What the client library needs from a local training implementation."""

    @property
    def name(self) -> str:
        """The client name shown to the operator."""
        ...

    def signature(self) -> Record:
        """Return ``{parameter: {"shape": [...], "dtype": "..."}}``."""
        ...

    def start_round(self, global_parameters: Parameters) -> None:
        """Load the round's global parameters into the local model."""
        ...

    def train(
        self,
        objective: LocalObjective | None,
        local_epochs: int,
    ) -> LocalTrainingResult:
        """Train locally and return parameters, samples and metrics."""
        ...


@dataclass(frozen=True, slots=True)
class RoundRecord:
    """One accepted local round, recorded for logging and the local summary."""

    round: int
    samples: int
    metrics: dict[str, float]
    seconds: float


@dataclass(frozen=True, slots=True)
class SessionOutcome:
    """How a session ended, including every round this client trained."""

    status: Literal["completed", "failed"]
    best_round: int | None = None
    failure: str | None = None
    detail: str = ""
    rounds: tuple[RoundRecord, ...] = ()
    final_round: int | None = None
    final_metrics: dict[str, float] | None = None


class FederatedSession:
    """One client's participation in one federated room."""

    def __init__(
        self,
        *,
        base_url: str,
        room_id: str,
        join_secret: str,
        worker: RoundWorker,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = _DEFAULT_TIMEOUT,
        strategy_config: Mapping[str, Any] | None = None,
        poll_seconds: float | None = None,
        max_upload_retries: int = 2,
        on_round: Callable[[RoundRecord], None] | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.room_id = room_id
        self.join_secret = join_secret
        self.worker = worker
        self.transport = transport
        self.timeout = timeout
        self.strategy_config = dict(strategy_config or {})
        self.poll_seconds = poll_seconds
        self.max_upload_retries = max(0, max_upload_retries)
        self.on_round = on_round
        self.rounds: list[RoundRecord] = []

    async def run(self) -> SessionOutcome:
        """Join the room and run until it completes or fails."""
        async with httpx.AsyncClient(
            base_url=self.base_url,
            transport=self.transport,
            timeout=self.timeout,
            headers={"accept": "application/json"},
            trust_env=False,
        ) as http:
            join = await self._join(http)
            client_strategy = self._client_strategy(join)
            token = join.client_token
            poll = self.poll_seconds or join.poll_seconds
            retries = 0
            while True:
                task = await self._request_task(http, token, poll)
                if isinstance(task, TaskWaiting):
                    # The server reports how often to poll.  Sleep between
                    # waiting responses so a scripted transport cannot spin the
                    # event loop and concurrent sessions get a turn.
                    await asyncio.sleep(poll)
                    continue
                if isinstance(task, TaskCompleted):
                    return await self._completed_outcome(http, token, join, task)
                if isinstance(task, TaskFailed):
                    return SessionOutcome(
                        "failed",
                        failure=task.reason,
                        detail=task.detail,
                        rounds=tuple(self.rounds),
                    )
                assert isinstance(task, TaskTrain)
                try:
                    await self._train_and_upload(http, token, client_strategy, task)
                except FederatedClientError as exc:
                    if exc.symbol not in _RETRYABLE_SYMBOLS or retries >= self.max_upload_retries:
                        raise
                    retries += 1
                else:
                    retries = 0

    # ---- protocol steps ----

    async def _completed_outcome(
        self,
        http: httpx.AsyncClient,
        token: str,
        join: JoinResponse,
        task: TaskCompleted,
    ) -> SessionOutcome:
        """Evaluate the final global model when the worker offers to."""
        final_round: int | None = None
        final_metrics: dict[str, float] | None = None
        detail = ""
        final_eval = getattr(self.worker, "final_eval", None)
        if callable(final_eval):
            try:
                model_bytes = await self._model(http, token, join.rounds)
                parameters = await asyncio.to_thread(decode, model_bytes)
                raw = await asyncio.to_thread(final_eval, parameters)
                if not isinstance(raw, dict):
                    raise TypeError("final evaluation must return a metric object")
                final_metrics = {str(name): float(value) for name, value in raw.items()}
                final_round = join.rounds
            except Exception as exc:
                final_round = None
                final_metrics = None
                detail = f"{type(exc).__name__}: {exc}"
        return SessionOutcome(
            "completed",
            best_round=task.best_round,
            detail=detail,
            rounds=tuple(self.rounds),
            final_round=final_round,
            final_metrics=final_metrics,
        )

    async def _join(self, http: httpx.AsyncClient) -> JoinResponse:
        request = JoinRequest(
            join_secret=self.join_secret,
            client_name=self.worker.name,
            signature=self.worker.signature(),
        )
        data = await self._success(
            http,
            "POST",
            f"/api/v1/rooms/{self.room_id}/join",
            json=request.model_dump(mode="json"),
            expected=JoinResponse,
        )
        return data

    def _client_strategy(self, join: JoinResponse) -> Any:
        try:
            _server, client = create_strategy(
                join.strategy.name,
                join.strategy.parameters,
            )
        except ValueError as exc:
            raise FederatedClientError(f"服务端下发的策略无效：{exc}") from exc
        return client

    async def _request_task(
        self,
        http: httpx.AsyncClient,
        token: str,
        poll_seconds: float,
    ) -> TaskWaiting | TaskTrain | TaskCompleted | TaskFailed:
        response = await http.get(
            f"/api/v1/rooms/{self.room_id}/task",
            params={"wait_seconds": poll_seconds},
            headers=_authorization(token),
        )
        envelope = self._envelope(response)
        return _parse_task(envelope.data)

    async def _train_and_upload(
        self,
        http: httpx.AsyncClient,
        token: str,
        client_strategy: Any,
        task: TaskTrain,
    ) -> None:
        model_bytes = await self._model(http, token, task.model_version)
        global_parameters = await asyncio.to_thread(decode, model_bytes)
        context = await asyncio.to_thread(decode_context, task.context.model_dump())
        config = self._config(task)
        await asyncio.to_thread(self.worker.start_round, global_parameters)
        session = await asyncio.to_thread(
            client_strategy.start,
            context,
            global_parameters,
            config,
        )
        started = time.monotonic()
        result = await asyncio.to_thread(
            self.worker.train,
            session.objective,
            task.local_epochs,
        )
        seconds = time.monotonic() - started
        update = await asyncio.to_thread(
            client_strategy.finish,
            session,
            result,
            context,
            global_parameters,
            config,
        )
        weights = await asyncio.to_thread(encode, update.parameters)
        metrics = {name: float(value) for name, value in update.metrics.items()}
        meta = UpdateMeta(
            samples=update.samples,
            metrics=metrics,
            context=encode_context(update.state),
        )
        data = await self._success(
            http,
            "PUT",
            f"/api/v1/rooms/{self.room_id}/rounds/{task.round}/update",
            files={
                "weights": (
                    "update.safetensors",
                    weights,
                    "application/octet-stream",
                )
            },
            data={"meta": meta.model_dump_json()},
            headers=_authorization(token),
            expected=UpdateResponse,
        )
        if not data.accepted:
            raise UpdateRejectedError("服务端没有接受本次更新", symbol="invalid_update")
        record = RoundRecord(
            round=task.round,
            samples=update.samples,
            metrics=metrics,
            seconds=seconds,
        )
        self.rounds.append(record)
        if self.on_round is not None:
            self.on_round(record)

    def _config(self, task: TaskTrain) -> Record:
        config: Record = dict(self.strategy_config)
        config["client_name"] = self.worker.name
        config["round"] = task.round
        config["local_epochs"] = task.local_epochs
        learning_rate = getattr(self.worker, "local_learning_rate", None)
        if learning_rate is not None:
            config.setdefault("local_learning_rate", learning_rate)
        return config

    async def _model(
        self,
        http: httpx.AsyncClient,
        token: str,
        version: int,
    ) -> bytes:
        response = await http.get(
            f"/api/v1/rooms/{self.room_id}/model",
            params={"version": version},
            headers=_authorization(token),
        )
        if response.status_code >= 400:
            self._raise_error(response)
        return response.content

    # ---- envelopes and errors ----

    async def _success(
        self,
        http: httpx.AsyncClient,
        method: str,
        path: str,
        *,
        expected: type[_Model],
        **kwargs: Any,
    ) -> _Model:
        response = await http.request(method, path, **kwargs)
        envelope = self._envelope(response)
        try:
            return expected.model_validate(envelope.data)
        except ValidationError as exc:
            raise FederatedClientError(
                f"服务端响应格式无效：{exc}",
                status_code=response.status_code,
                details=exc.errors(include_url=False),
            ) from exc

    def _envelope(self, response: httpx.Response) -> Envelope[Any]:
        if response.status_code >= 400:
            self._raise_error(response)
        try:
            envelope = Envelope[Any].model_validate(response.json())
        except (ValidationError, ValueError) as exc:
            raise FederatedClientError(
                f"服务端响应不是有效 JSON：{exc}",
                status_code=response.status_code,
            ) from exc
        if envelope.code != 0:
            raise FederatedClientError(
                envelope.message,
                status_code=response.status_code,
                code=envelope.code,
            )
        return envelope

    @staticmethod
    def _raise_error(response: httpx.Response) -> None:
        try:
            payload = ErrorEnvelope.model_validate(response.json())
        except ValidationError, ValueError:
            raise FederatedClientError(
                f"服务端返回 HTTP {response.status_code}",
                status_code=response.status_code,
            ) from None
        error = payload.data
        error_class: type[FederatedClientError] = FederatedClientError
        if response.status_code == 401 or error.error == "unauthorized":
            error_class = AuthenticationError
        elif error.error == "model_mismatch":
            error_class = ModelMismatchError
        elif error.error == "invalid_update":
            error_class = UpdateRejectedError
        elif error.error == "conflict":
            error_class = ConflictError
        raise error_class(
            payload.message,
            status_code=response.status_code,
            symbol=error.error,
            code=payload.code,
            details=error.details,
        )


def _authorization(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _parse_task(data: Any) -> TaskWaiting | TaskTrain | TaskCompleted | TaskFailed:
    if not isinstance(data, dict):
        raise FederatedClientError("任务响应缺少 data 对象")
    status = data.get("status")
    models = {
        "waiting": TaskWaiting,
        "train": TaskTrain,
        "completed": TaskCompleted,
        "failed": TaskFailed,
    }
    model = models.get(status)
    if model is None:
        raise FederatedClientError(f"未知的任务状态：{status!r}")
    try:
        return model.model_validate(data)
    except ValidationError as exc:
        raise FederatedClientError(f"任务响应格式无效：{exc}") from exc

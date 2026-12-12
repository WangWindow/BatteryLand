"""Operator-side HTTP client for the separate federated server's room API.

The server project owns the federated wire protocol.  Until it publishes its
own package, this module mirrors only the operator-facing subset this platform
needs: creating a room, reading its progress, result and best/last weights,
listing rooms and aborting a room.  It deliberately does not import the server
project, so the approved protocol mirror remains the only cross-project
contract.

The operator token is an explicit constructor argument (the future controller
reads it from the environment) and is attached only to each request's
``Authorization`` header.  It is never placed in a URL, written to disk, logged
or included in :func:`repr` or in an exception raised here.

Room creation is not idempotent.  A ``POST /operator/rooms`` whose outcome
cannot be confirmed may have created the room, so
:meth:`OperatorClient.create_room` raises :class:`AmbiguousCreateError` instead
of retrying: this includes transport and response-decoding failures, 3xx/5xx
responses, proxy-generated 408/429 timeouts or rate limits, and unusable 2xx
success payloads (including a missing join secret).  The server's definitive
4xx rejections keep their structured error subclasses.  The controller must
inspect the room list before trying again.  The join secret is returned exactly
once, hidden from reprs, and never placed in an exception.
"""

from __future__ import annotations

from typing import Any, BinaryIO, Literal, Never, TypeVar
from urllib.parse import quote, urlsplit

import httpx
from pydantic import BaseModel, ConfigDict, Field, RootModel, ValidationError

type RoomStatus = Literal["waiting", "training", "completed", "failed"]
type FailureReason = Literal["join_timeout", "too_few_updates", "aborted", "error"]

_Model = TypeVar("_Model", bound=BaseModel)

_OPERATOR_URL_ERROR = "operator server URL must be a clean http(s) origin"
_AMBIGUOUS_CREATE_MESSAGE = "创建房间请求的结果未知；房间可能已经创建，重试前请先查询房间列表"
# A reverse proxy can synthesize these after forwarding the create, even when
# the origin completed the request, so they are not definitive rejections.
_AMBIGUOUS_CREATE_STATUSES = frozenset({408, 429})

# Server error text is untrusted and may echo credentials.  These fixed
# messages are the only error text this client exposes.
_SAFE_ERROR_MESSAGES: dict[str, str] = {
    "invalid_input": "operator request was invalid",
    "not_found": "operator resource was not found",
    "unauthorized": "operator authentication failed",
    "conflict": "operator request conflicts with the room state",
    "model_mismatch": "federated model mismatch",
    "invalid_update": "federated update was rejected",
    "internal": "federated server reported an internal error",
}


def _safe_error_message(symbol: str, status_code: int) -> str:
    """Map an untrusted error symbol and the HTTP status to fixed text."""
    message = _SAFE_ERROR_MESSAGES.get(symbol)
    if message is not None:
        return message
    if status_code in {401, 403}:
        return "operator authentication failed"
    if status_code == 404:
        return "operator resource was not found"
    if status_code == 409:
        return "operator request conflicts with the room state"
    if 400 <= status_code < 500:
        return "operator request was rejected"
    if status_code >= 500:
        return "federated server reported an internal error"
    return "operator request failed"


def _operator_origin(base_url: str) -> str:
    """Return a canonical clean origin without echoing rejected URL parts."""
    try:
        parts = urlsplit(base_url)
        if (
            parts.scheme not in {"http", "https"}
            or not parts.netloc
            or parts.hostname is None
            or parts.username is not None
            or parts.password is not None
            or parts.query
            or parts.fragment
            or parts.path not in {"", "/"}
        ):
            raise ValueError(_OPERATOR_URL_ERROR)
        _ = parts.port
    except TypeError, ValueError:
        raise ValueError(_OPERATOR_URL_ERROR) from None
    return f"{parts.scheme}://{parts.netloc}"


class _StrictModel(BaseModel):
    """Mirror the server's request and response model rules."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class _Envelope[T](BaseModel):
    """The platform envelope used for operator responses."""

    code: Literal[0] = 0
    message: str = "ok"
    data: T


class _ErrorData(_StrictModel):
    error: str
    details: Any = None


class _ErrorEnvelope(_StrictModel):
    code: int
    message: str
    data: _ErrorData


# ---- operator request and response models ----


class StrategySpec(_StrictModel):
    """A federated strategy name and its JSON parameters."""

    name: str = Field(min_length=1)
    parameters: dict[str, Any] = Field(default_factory=dict)


class RoomSpec(_StrictModel):
    """The operator-provided description of one room.

    The fields and defaults mirror the server's operator contract.  The client
    sends this object as the JSON ``spec`` form field when creating a room.
    """

    name: str = ""
    rounds: int = Field(ge=1)
    local_epochs: int = Field(ge=1)
    expected_clients: int = Field(ge=1)
    min_updates: int | None = Field(default=None, gt=0)
    max_concurrent: int | None = Field(default=None, gt=0)
    join_timeout_seconds: float = Field(default=120.0, gt=0)
    round_timeout_seconds: float = Field(default=300.0, gt=0)
    poll_seconds: float = Field(default=1.0, gt=0)
    strategy: StrategySpec
    evaluation: dict[str, Any] = Field(default_factory=dict)
    best_metric: str = Field(default="loss", min_length=1, max_length=128)
    best_mode: Literal["min", "max"] = "min"


class RoomCreated(_StrictModel):
    """The one operator response that carries the join secret."""

    room_id: str
    join_secret: str = Field(repr=False)
    status: RoomStatus
    rounds: int
    expected_clients: int


class JoinedClient(_StrictModel):
    """A client that joined a room; its token is never exposed."""

    client_id: str
    name: str


class UploadRejection(_StrictModel):
    """One refused upload, kept so the operator can see retries."""

    client: str
    round: int
    symbol: str
    message: str
    details: Any = None


class FailureInfo(_StrictModel):
    """Why a room stopped early."""

    reason: FailureReason
    detail: str = ""


class RoomProgress(_StrictModel):
    """The operator's view of a room at one moment."""

    room_id: str
    name: str
    status: RoomStatus
    round: int
    rounds: int
    expected_clients: int
    min_updates: int
    max_concurrent: int
    joined: list[JoinedClient]
    uploads: int
    permits: int
    rejections: list[UploadRejection]
    best_round: int | None = None
    failure: FailureInfo | None = None
    join_seconds_remaining: float | None = None
    round_seconds_remaining: float | None = None


class RoundResult(_StrictModel):
    """One finished round and the aggregate metrics it produced."""

    round: int
    clients: list[str]
    samples: int
    client_metrics: dict[str, dict[str, float]]
    validation: dict[str, float]
    test: dict[str, float]


class RoomResult(_StrictModel):
    """A room's finished rounds and terminal outcome."""

    room_id: str
    name: str
    status: RoomStatus
    strategy: str
    rounds: int
    completed_rounds: int
    best_round: int | None
    failure: FailureInfo | None
    round_results: list[RoundResult]


class RoomSummary(_StrictModel):
    """One compact entry in the operator's room list."""

    room_id: str
    name: str
    status: RoomStatus
    round: int
    rounds: int
    expected_clients: int
    joined: int
    best_round: int | None = None
    failure: FailureInfo | None = None


class _RoomList(RootModel[list[RoomSummary]]):
    """The room list payload, validated as one root model."""


# ---- errors ----


class OperatorError(Exception):
    """A refused operator request or an invalid operator response."""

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


class AmbiguousCreateError(OperatorError):
    """A room-creation attempt's outcome is unknown; it may have created a room.

    The request was not retried.  The controller must query the operator room
    list before deciding whether another create is safe.
    """


class OperatorAuthenticationError(OperatorError):
    """The operator token was refused."""


class OperatorNotFoundError(OperatorError):
    """The room or requested artifact does not exist."""


class OperatorConflictError(OperatorError):
    """The room is in a state that does not allow the request."""


class OperatorProtocolError(OperatorError):
    """The server response did not match the operator contract."""


# ---- client ----


class OperatorClient:
    """One operator connection to one federated server origin.

    Use the client as an asynchronous context manager so the underlying HTTP
    connection pool is closed::

        async with OperatorClient(base_url, token=token) as operator:
            created = await operator.create_room(spec, model_bytes)

    ``transport`` exists for tests and for an in-process ASGI server; the
    default transport never retries requests.  Environment proxy settings are
    ignored so the bearer token cannot be sent to an ambient proxy.
    """

    def __init__(
        self,
        base_url: str,
        token: str,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = 30.0,
    ) -> None:
        self.base_url = _operator_origin(base_url)
        if not isinstance(token, str) or not token.strip():
            raise ValueError("operator token must be a non-empty string")
        self._token = token
        self._http = httpx.AsyncClient(
            base_url=self.base_url,
            transport=transport,
            timeout=timeout,
            follow_redirects=False,
            trust_env=False,
            headers={"accept": "application/json"},
        )

    def __repr__(self) -> str:
        return f"{type(self).__name__}(base_url={self.base_url!r})"

    async def __aenter__(self) -> OperatorClient:
        return self

    async def __aexit__(self, *exc_info: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        """Close the underlying HTTP connection pool."""
        await self._http.aclose()

    # ---- room operations ----

    async def create_room(self, spec: RoomSpec, model: bytes | BinaryIO) -> RoomCreated:
        """Create one room from ``spec`` and the initial safetensors model.

        ``model`` may be raw bytes or an already-opened binary file.  The file
        is read by the HTTP client and is not closed here.  Any outcome that
        cannot be confirmed may have created the room: transport or response
        decoding failures, 3xx/5xx responses, proxy-generated 408/429 responses,
        and unusable 2xx success payloads (including a missing join secret)
        raise :class:`AmbiguousCreateError`.  The server's definitive 4xx
        rejections keep their structured error subclasses.  This POST is never
        retried.
        """
        response: httpx.Response | None = None
        try:
            response = await self._http.post(
                "/api/v1/operator/rooms",
                data={"spec": spec.model_dump_json()},
                files={
                    "model": (
                        "model.safetensors",
                        model,
                        "application/octet-stream",
                    )
                },
                headers=self._authorization(),
            )
        except httpx.TransportError, httpx.DecodingError:
            pass
        if response is None:
            # Raised outside the handler so the underlying exception (whose
            # text may include request details or a server error body) is not
            # retained as __context__ either.
            raise AmbiguousCreateError(_AMBIGUOUS_CREATE_MESSAGE) from None
        return self._validated_create(response)

    async def list_rooms(self) -> list[RoomSummary]:
        """Return every room's compact operator summary."""
        response = await self._request("GET", "/api/v1/operator/rooms")
        return self._validated(response, _RoomList).root

    async def progress(self, room_id: str) -> RoomProgress:
        """Return one room's current operator view."""
        response = await self._request("GET", _room_path(room_id))
        return self._validated(response, RoomProgress)

    async def result(self, room_id: str) -> RoomResult:
        """Return one room's finished rounds and terminal outcome."""
        response = await self._request("GET", _room_path(room_id, "/result"))
        return self._validated(response, RoomResult)

    async def best_weights(self, room_id: str) -> bytes:
        """Return the best round's safetensors bytes."""
        return await self._weights(room_id, "best")

    async def last_weights(self, room_id: str) -> bytes:
        """Return the last aggregated (or initial) safetensors bytes."""
        return await self._weights(room_id, "last")

    async def abort(self, room_id: str) -> RoomProgress:
        """Abort a waiting or training room and return its final progress."""
        response = await self._request("POST", _room_path(room_id, "/abort"))
        return self._validated(response, RoomProgress)

    # ---- HTTP plumbing ----

    async def _request(self, method: str, path: str) -> httpx.Response:
        response: httpx.Response | None = None
        try:
            response = await self._http.request(method, path, headers=self._authorization())
        except httpx.TransportError, httpx.DecodingError:
            pass
        if response is None:
            # Only create_room can lose a one-time secret, so every other
            # request may report a transport failure as a plain OperatorError.
            # The original exception is dropped outside the handler: it can
            # contain the URL, headers or a server error body, and must not
            # become this error's cause or context.
            raise OperatorError("operator request failed due to a transport error") from None
        return response

    async def _weights(self, room_id: str, kind: Literal["best", "last"]) -> bytes:
        response = await self._request("GET", _room_path(room_id, f"/weights/{kind}"))
        if response.status_code >= 400:
            self._raise_error(response)
        return response.content

    def _authorization(self) -> dict[str, str]:
        # Scoped to one request; the token is never a client-wide default header.
        return {"Authorization": f"Bearer {self._token}"}

    def _validated_create(self, response: httpx.Response) -> RoomCreated:
        """Validate a room-creation response without losing a created room.

        A 3xx/5xx response may come from a proxy after the origin already
        committed the room, and a proxy-generated 408/429 can likewise arrive
        after forwarding.  An unusable 2xx success payload (including one
        missing the one-time join secret) leaves the room unrecoverable.  All
        of those are ambiguous; only the server's definitive 4xx rejections
        are structured.
        """
        status = response.status_code
        if status in _AMBIGUOUS_CREATE_STATUSES or 300 <= status < 400 or status >= 500:
            raise AmbiguousCreateError(_AMBIGUOUS_CREATE_MESSAGE) from None
        if status >= 400:
            self._raise_error(response)
        try:
            return self._validated(response, RoomCreated)
        except OperatorProtocolError:
            pass
        # Raised outside the handler so _validated's protocol exception (and
        # its sanitized details) is not retained as __context__ either.
        raise AmbiguousCreateError(_AMBIGUOUS_CREATE_MESSAGE) from None

    def _validated(self, response: httpx.Response, expected: type[_Model]) -> _Model:
        if response.status_code >= 400:
            self._raise_error(response)
        envelope: _Envelope[Any] | None = None
        try:
            envelope = _Envelope[Any].model_validate(response.json())
        except ValidationError, ValueError:
            pass
        if envelope is None:
            raise OperatorProtocolError(
                f"operator response is not a valid envelope (HTTP {response.status_code})",
                status_code=response.status_code,
            ) from None
        details: list[dict[str, Any]] | None = None
        try:
            return expected.model_validate(envelope.data)
        except ValidationError as exc:
            # Summarize inside the handler, then raise outside it so the
            # pydantic exception (whose text includes the input, possibly the
            # join secret) is not kept as ``__context__`` either.
            details = _validation_details(exc)
        raise OperatorProtocolError(
            "operator response does not match the expected contract",
            status_code=response.status_code,
            details=details,
        ) from None

    @staticmethod
    def _raise_error(response: httpx.Response) -> Never:
        payload: _ErrorEnvelope | None = None
        try:
            payload = _ErrorEnvelope.model_validate(response.json())
        except ValidationError, ValueError:
            pass
        if payload is None:
            raise OperatorError(
                f"operator request failed with HTTP {response.status_code}",
                status_code=response.status_code,
            ) from None
        error = payload.data
        symbol = error.error if error.error in _SAFE_ERROR_MESSAGES else None
        error_type: type[OperatorError] = OperatorError
        if response.status_code in {401, 403} or symbol == "unauthorized":
            error_type = OperatorAuthenticationError
        elif response.status_code == 404 or symbol == "not_found":
            error_type = OperatorNotFoundError
        elif response.status_code == 409 or symbol == "conflict":
            error_type = OperatorConflictError
        # Do not forward payload.message or payload.data.details: both are
        # untrusted and an error response could echo the operator token or the
        # one-time join secret.  The symbol is also kept only when it is one of
        # the known server symbols; otherwise it becomes None.  Status, safe
        # symbol and code remain available for structured handling.
        raise error_type(
            _safe_error_message(symbol or "", response.status_code),
            status_code=response.status_code,
            symbol=symbol,
            code=payload.code,
            details=None,
        )


def _room_path(room_id: str, suffix: str = "") -> str:
    if not isinstance(room_id, str) or not room_id.strip():
        raise ValueError("room id must be a non-empty string")
    return f"/api/v1/operator/rooms/{quote(room_id, safe='')}{suffix}"


def _validation_details(exc: ValidationError) -> list[dict[str, Any]]:
    """Summarize a validation error without values or untrusted field names.

    Pydantic's input and context are excluded, ``msg`` is omitted because a
    future validator could include input in it, and field names are replaced by
    a constant because a malicious response can choose them (for example an
    unknown field named after the operator token).  Only the pydantic error
    type and integer array positions remain.
    """
    return [
        {
            "loc": [item if isinstance(item, int) else "<field>" for item in error.get("loc", ())],
            "type": str(error.get("type", "")),
        }
        for error in exc.errors(
            include_url=False,
            include_context=False,
            include_input=False,
        )
    ]


__all__ = [
    "AmbiguousCreateError",
    "FailureInfo",
    "JoinedClient",
    "OperatorAuthenticationError",
    "OperatorClient",
    "OperatorConflictError",
    "OperatorError",
    "OperatorNotFoundError",
    "OperatorProtocolError",
    "RoomCreated",
    "RoomProgress",
    "RoomResult",
    "RoomSpec",
    "RoomSummary",
    "RoundResult",
    "StrategySpec",
    "UploadRejection",
]

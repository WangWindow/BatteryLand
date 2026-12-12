"""Operator client tests against scripted HTTP responses.

``httpx.MockTransport`` stands in for the separate federated server.  The tests
pin request paths, request-scoped bearer headers, multipart room creation,
envelope and payload validation, structured errors, and the non-idempotent
create path, including how every transport failure class is classified.
"""

from __future__ import annotations

import asyncio
import io
import json
from collections.abc import Callable
from email.parser import BytesParser
from email.policy import default
from typing import Any

import httpx
import pytest

from batteryland.providers.deeplatform.federated.room.operator import (
    AmbiguousCreateError,
    OperatorAuthenticationError,
    OperatorClient,
    OperatorConflictError,
    OperatorError,
    OperatorNotFoundError,
    OperatorProtocolError,
    RoomSpec,
    StrategySpec,
)

TOKEN = "operator-token-0e3d8a1f-not-for-logs"
SECRET = "join-secret-5a7c2b9e-not-for-errors"
BASE_URL = "http://federated.test"
ROOM_ID = "room-1"
ERROR_CODES = {
    "invalid_input": 2001,
    "not_found": 2002,
    "unauthorized": 2003,
    "conflict": 2004,
    "model_mismatch": 2005,
    "invalid_update": 2006,
    "internal": 2007,
}

# One representative of each transport failure family the operator client must
# classify: connect timeout, read timeout, connect, read, write and protocol.
TRANSPORT_ERRORS = [
    httpx.ConnectTimeout,
    httpx.ReadTimeout,
    httpx.ConnectError,
    httpx.ReadError,
    httpx.WriteError,
    httpx.RemoteProtocolError,
]


def _success(data: object, status: int = 200) -> httpx.Response:
    return httpx.Response(
        status,
        json={"code": 0, "message": "ok", "data": data},
    )


def _failure(
    status: int,
    symbol: str,
    message: str = "request refused",
    details: object = None,
) -> httpx.Response:
    return httpx.Response(
        status,
        json={
            "code": ERROR_CODES.get(symbol, 2000),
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
        if isinstance(name, str):
            parts[name] = part.get_payload(decode=True) or b""
    return parts


def _spec() -> RoomSpec:
    return RoomSpec(
        name="operator test",
        rounds=2,
        local_epochs=1,
        expected_clients=2,
        min_updates=2,
        max_concurrent=2,
        join_timeout_seconds=30.0,
        round_timeout_seconds=60.0,
        poll_seconds=0.5,
        strategy=StrategySpec(name="fedavg", parameters={}),
        evaluation={},
    )


def _created() -> dict[str, Any]:
    return {
        "room_id": ROOM_ID,
        "join_secret": SECRET,
        "status": "waiting",
        "rounds": 2,
        "expected_clients": 2,
    }


def _created_without_secret() -> dict[str, Any]:
    payload = _created()
    del payload["join_secret"]
    return payload


def _created_with_untrusted_extra_field() -> dict[str, Any]:
    payload = _created()
    payload[f"{TOKEN}-{SECRET}"] = SECRET
    return payload


def _assert_error_does_not_leak(error: BaseException) -> None:
    for text in (
        str(error),
        repr(error),
        repr(error.args),
        repr(getattr(error, "status_code", None)),
        repr(getattr(error, "symbol", None)),
        repr(getattr(error, "details", None)),
        repr(error.__cause__),
        repr(error.__context__),
    ):
        assert TOKEN not in text
        assert SECRET not in text


def _progress(**overrides: Any) -> dict[str, Any]:
    value: dict[str, Any] = {
        "room_id": ROOM_ID,
        "name": "operator test",
        "status": "waiting",
        "round": 0,
        "rounds": 2,
        "expected_clients": 2,
        "min_updates": 2,
        "max_concurrent": 2,
        "joined": [],
        "uploads": 0,
        "permits": 0,
        "rejections": [],
        "best_round": None,
        "failure": None,
        "join_seconds_remaining": 29.0,
        "round_seconds_remaining": None,
    }
    value.update(overrides)
    return value


def _result(**overrides: Any) -> dict[str, Any]:
    value: dict[str, Any] = {
        "room_id": ROOM_ID,
        "name": "operator test",
        "status": "waiting",
        "strategy": "fedavg",
        "rounds": 2,
        "completed_rounds": 0,
        "best_round": None,
        "failure": None,
        "round_results": [],
    }
    value.update(overrides)
    return value


def _summary(**overrides: Any) -> dict[str, Any]:
    value: dict[str, Any] = {
        "room_id": ROOM_ID,
        "name": "operator test",
        "status": "waiting",
        "round": 0,
        "rounds": 2,
        "expected_clients": 2,
        "joined": 0,
        "best_round": None,
        "failure": None,
    }
    value.update(overrides)
    return value


def test_operator_paths_and_request_scoped_bearer_headers() -> None:
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        method, path = request.method, request.url.path
        if method == "POST" and path == "/api/v1/operator/rooms":
            return _success(_created(), 201)
        if method == "GET" and path == "/api/v1/operator/rooms":
            return _success([_summary()])
        if method == "GET" and path == f"/api/v1/operator/rooms/{ROOM_ID}":
            return _success(_progress())
        if method == "GET" and path == f"/api/v1/operator/rooms/{ROOM_ID}/result":
            return _success(_result())
        if method == "GET" and path == f"/api/v1/operator/rooms/{ROOM_ID}/weights/best":
            return httpx.Response(200, content=b"best-weights")
        if method == "GET" and path == f"/api/v1/operator/rooms/{ROOM_ID}/weights/last":
            return httpx.Response(200, content=b"last-weights")
        if method == "POST" and path == f"/api/v1/operator/rooms/{ROOM_ID}/abort":
            return _success(
                _progress(
                    status="failed",
                    failure={"reason": "aborted", "detail": "操作员中止了房间"},
                )
            )
        return _failure(404, "not_found", "未知路径")

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            assert TOKEN not in repr(operator)
            created = await operator.create_room(_spec(), b"initial-model")
            assert created.room_id == ROOM_ID
            assert created.join_secret == SECRET
            assert SECRET not in repr(created)
            assert SECRET not in str(created)

            summaries = await operator.list_rooms()
            assert [summary.room_id for summary in summaries] == [ROOM_ID]
            assert (await operator.progress(ROOM_ID)).status == "waiting"
            assert (await operator.result(ROOM_ID)).completed_rounds == 0
            assert await operator.best_weights(ROOM_ID) == b"best-weights"
            assert await operator.last_weights(ROOM_ID) == b"last-weights"
            aborted = await operator.abort(ROOM_ID)
            assert aborted.status == "failed"
            assert aborted.failure is not None
            assert aborted.failure.reason == "aborted"

    asyncio.run(scenario())

    assert [(request.method, request.url.path) for request in requests] == [
        ("POST", "/api/v1/operator/rooms"),
        ("GET", "/api/v1/operator/rooms"),
        ("GET", f"/api/v1/operator/rooms/{ROOM_ID}"),
        ("GET", f"/api/v1/operator/rooms/{ROOM_ID}/result"),
        ("GET", f"/api/v1/operator/rooms/{ROOM_ID}/weights/best"),
        ("GET", f"/api/v1/operator/rooms/{ROOM_ID}/weights/last"),
        ("POST", f"/api/v1/operator/rooms/{ROOM_ID}/abort"),
    ]
    assert all(request.headers["authorization"] == f"Bearer {TOKEN}" for request in requests)
    assert all(TOKEN not in str(request.url) for request in requests)


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        (b"model-bytes", b"model-bytes"),
        (io.BytesIO(b"file-model-bytes"), b"file-model-bytes"),
    ],
)
def test_create_room_sends_spec_and_model_as_multipart(
    model: bytes | io.BytesIO,
    expected: bytes,
) -> None:
    captured: dict[str, dict[str, bytes]] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["parts"] = _multipart(request)
        return _success(_created(), 201)

    spec = _spec()

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            assert (await operator.create_room(spec, model)).room_id == ROOM_ID

    asyncio.run(scenario())

    parts = captured["parts"]
    assert json.loads(parts["spec"]) == json.loads(spec.model_dump_json())
    assert parts["model"] == expected
    assert SECRET.encode() not in parts["spec"]


def test_create_timeout_is_ambiguous_and_not_retried() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise httpx.ReadTimeout("timed out", request=request)

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(AmbiguousCreateError) as captured:
                await operator.create_room(_spec(), b"initial-model")
            assert TOKEN not in str(captured.value)
            assert SECRET not in str(captured.value)

    asyncio.run(scenario())
    assert calls == 1


@pytest.mark.parametrize("error_type", TRANSPORT_ERRORS)
def test_create_transport_error_is_ambiguous_and_not_retried(
    error_type: type[httpx.TransportError],
) -> None:
    """No transport failure may be mistaken for a definitely-absent room.

    The server may have created the room before a read/write/protocol failure,
    so every class is ambiguous and the POST is attempted exactly once.  The
    original exception, whose message can echo request or server data, must
    not survive as text, cause or context.
    """
    calls = 0
    leak = f"{TOKEN}:{SECRET}"

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise error_type(leak, request=request)

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(AmbiguousCreateError) as captured:
                await operator.create_room(_spec(), b"initial-model")
            error = captured.value
            assert error.status_code is None
            assert error.symbol is None
            assert error.details is None
            assert error.__cause__ is None
            assert error.__context__ is None
            for text in (
                str(error),
                repr(error),
                repr(error.args),
                repr(error.__cause__),
                repr(error.__context__),
            ):
                assert TOKEN not in text
                assert SECRET not in text
                assert leak not in text

    asyncio.run(scenario())
    assert calls == 1


@pytest.mark.parametrize("error_type", TRANSPORT_ERRORS)
def test_non_create_transport_error_is_safe_operator_error_and_not_retried(
    error_type: type[httpx.TransportError],
) -> None:
    """Non-create requests report a fixed OperatorError without the exception."""
    calls = 0
    leak = f"{TOKEN}:{SECRET}"
    room_id = leak

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise error_type(leak, request=request)

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(OperatorError) as captured:
                await operator.progress(room_id)
            error = captured.value
            assert type(error) is OperatorError
            assert not isinstance(error, AmbiguousCreateError)
            assert error.status_code is None
            assert error.symbol is None
            assert error.details is None
            assert str(error) == "operator request failed due to a transport error"
            assert error.__cause__ is None
            assert error.__context__ is None
            for text in (
                str(error),
                repr(error),
                repr(error.args),
                repr(error.__cause__),
                repr(error.__context__),
            ):
                assert TOKEN not in text
                assert SECRET not in text
                assert leak not in text
                assert "timed out" not in text
                assert "protocol" not in text
                assert "connect" not in text

    asyncio.run(scenario())
    assert calls == 1


def test_all_non_create_operations_share_the_safe_transport_error() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        raise httpx.RemoteProtocolError("server sent a malformed frame", request=request)

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            operations = (
                lambda: operator.list_rooms(),
                lambda: operator.progress(ROOM_ID),
                lambda: operator.result(ROOM_ID),
                lambda: operator.best_weights(ROOM_ID),
                lambda: operator.last_weights(ROOM_ID),
                lambda: operator.abort(ROOM_ID),
            )
            for operation in operations:
                with pytest.raises(OperatorError) as captured:
                    await operation()
                error = captured.value
                assert type(error) is OperatorError
                assert not isinstance(error, AmbiguousCreateError)
                assert error.__cause__ is None
                assert error.__context__ is None

    asyncio.run(scenario())
    assert calls == 6


@pytest.mark.parametrize(
    ("status", "body"),
    [
        (301, b"moved"),
        (302, b"found"),
        (307, b"temporary redirect"),
        (500, b"internal error"),
        (502, b"bad gateway"),
        (503, b"service unavailable"),
    ],
)
def test_create_3xx_and_5xx_are_ambiguous_and_not_retried(
    status: int,
    body: bytes,
) -> None:
    """A proxy may return these after the origin already created the room."""
    calls = 0
    leak = f"{TOKEN}:{SECRET}".encode()

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        headers = {"location": "/redirected"} if 300 <= status < 400 else {}
        return httpx.Response(status, content=body + leak, headers=headers)

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(AmbiguousCreateError) as captured:
                await operator.create_room(_spec(), b"initial-model")
            error = captured.value
            assert error.status_code is None
            assert error.symbol is None
            assert error.details is None
            assert error.__cause__ is None
            assert error.__context__ is None
            _assert_error_does_not_leak(error)

    asyncio.run(scenario())
    assert calls == 1


@pytest.mark.parametrize("status", [408, 429])
def test_create_proxy_408_and_429_are_ambiguous_and_not_retried(status: int) -> None:
    """A proxy may generate these after forwarding the create to the origin."""
    calls = 0
    leak = f"{TOKEN}:{SECRET}".encode()

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(status, content=b"proxy response " + leak)

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(AmbiguousCreateError) as captured:
                await operator.create_room(_spec(), b"initial-model")
            error = captured.value
            assert error.status_code is None
            assert error.symbol is None
            assert error.details is None
            assert error.__cause__ is None
            assert error.__context__ is None
            _assert_error_does_not_leak(error)

    asyncio.run(scenario())
    assert calls == 1


@pytest.mark.parametrize(
    "make_response",
    [
        pytest.param(
            lambda: httpx.Response(201, text=f"{TOKEN}:{SECRET}"),
            id="non-json-body",
        ),
        pytest.param(lambda: httpx.Response(201, content=b""), id="empty-body"),
        pytest.param(
            lambda: _success({"room_id": ROOM_ID, "status": "waiting"}),
            id="missing-required-fields",
        ),
        pytest.param(
            lambda: _success(_created_without_secret()),
            id="missing-join-secret",
        ),
        pytest.param(
            lambda: _success(_created_with_untrusted_extra_field()),
            id="extra-untrusted-field",
        ),
        pytest.param(
            lambda: httpx.Response(
                201,
                json={"code": 7, "message": "bad", "data": _created()},
            ),
            id="non-zero-envelope-code",
        ),
    ],
)
def test_create_unusable_2xx_success_is_ambiguous_and_does_not_leak(
    make_response: Callable[[], httpx.Response],
) -> None:
    """A 2xx whose payload cannot be trusted may still have created the room."""
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return make_response()

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(AmbiguousCreateError) as captured:
                await operator.create_room(_spec(), b"initial-model")
            error = captured.value
            assert error.status_code is None
            assert error.symbol is None
            assert error.details is None
            assert error.__cause__ is None
            assert error.__context__ is None
            _assert_error_does_not_leak(error)

    asyncio.run(scenario())
    assert calls == 1


@pytest.mark.parametrize("mode", ["invalid-gzip", "raised"])
def test_create_decoding_error_is_ambiguous_and_does_not_leak(mode: str) -> None:
    """Response decoding happens after the server may have created the room."""
    calls = 0
    leak = f"{TOKEN}:{SECRET}"

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        if mode == "raised":
            raise httpx.DecodingError(leak, request=request)
        return httpx.Response(
            201,
            content=leak.encode("utf-8"),
            headers={"content-encoding": "gzip"},
        )

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(AmbiguousCreateError) as captured:
                await operator.create_room(_spec(), b"initial-model")
            error = captured.value
            assert error.status_code is None
            assert error.symbol is None
            assert error.details is None
            assert error.__cause__ is None
            assert error.__context__ is None
            _assert_error_does_not_leak(error)

    asyncio.run(scenario())
    assert calls == 1


def test_non_create_decoding_error_is_safe_operator_error() -> None:
    leak = f"{TOKEN}:{SECRET}"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            content=leak.encode("utf-8"),
            headers={"content-encoding": "gzip"},
        )

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(OperatorError) as captured:
                await operator.progress(ROOM_ID)
            error = captured.value
            assert type(error) is OperatorError
            assert not isinstance(error, AmbiguousCreateError)
            assert error.__cause__ is None
            assert error.__context__ is None
            _assert_error_does_not_leak(error)

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("status", "symbol", "error_type"),
    [
        (400, "invalid_input", OperatorError),
        (401, "unauthorized", OperatorAuthenticationError),
        (403, "unauthorized", OperatorAuthenticationError),
        (404, "not_found", OperatorNotFoundError),
        (409, "conflict", OperatorConflictError),
        (422, "invalid_input", OperatorError),
    ],
)
def test_create_definitive_4xx_keeps_structured_error(
    status: int,
    symbol: str,
    error_type: type[OperatorError],
) -> None:
    """Definitive rejections must not become ambiguous and must not leak."""
    calls = 0
    leak = f"{TOKEN}:{SECRET}"

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return _failure(status, symbol, message=leak, details={"echo": leak})

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(error_type) as captured:
                await operator.create_room(_spec(), b"initial-model")
            error = captured.value
            assert not isinstance(error, AmbiguousCreateError)
            assert error.status_code == status
            assert error.symbol == symbol
            assert error.code == ERROR_CODES[symbol]
            assert error.details is None
            assert error.__cause__ is None
            assert error.__context__ is None
            _assert_error_does_not_leak(error)

    asyncio.run(scenario())
    assert calls == 1


def test_create_4xx_without_envelope_keeps_status_without_leaking() -> None:
    leak = f"{TOKEN}:{SECRET}"

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, text=leak)

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(OperatorError) as captured:
                await operator.create_room(_spec(), b"initial-model")
            error = captured.value
            assert not isinstance(error, AmbiguousCreateError)
            assert error.status_code == 400
            assert error.symbol is None
            assert error.details is None
            assert error.__cause__ is None
            assert error.__context__ is None
            _assert_error_does_not_leak(error)

    asyncio.run(scenario())


def test_bad_token_is_structured_and_the_token_is_not_echoed() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _failure(401, "unauthorized", "操作员令牌无效")

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(OperatorAuthenticationError) as captured:
                await operator.progress(ROOM_ID)
            error = captured.value
            assert error.status_code == 401
            assert error.symbol == "unauthorized"
            assert error.code == ERROR_CODES["unauthorized"]
            text = str(error) + repr(error)
            assert TOKEN not in text
            assert SECRET not in text

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("status", "symbol", "error_type"),
    [
        (401, "unauthorized", OperatorAuthenticationError),
        (404, "not_found", OperatorNotFoundError),
        (409, "conflict", OperatorConflictError),
        (422, "invalid_input", OperatorError),
        (500, "internal", OperatorError),
        (418, "unexpected_server_symbol", OperatorError),
    ],
)
def test_malicious_error_payload_is_not_forwarded(
    status: int,
    symbol: str,
    error_type: type[OperatorError],
) -> None:
    leak = f"{TOKEN} {SECRET}"

    def handler(request: httpx.Request) -> httpx.Response:
        return _failure(
            status,
            symbol,
            message=leak,
            details={"echo": leak, "token": TOKEN, "secret": SECRET},
        )

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(error_type) as captured:
                await operator.progress(ROOM_ID)
            error = captured.value
            assert error.status_code == status
            safe_symbol = symbol if symbol in ERROR_CODES else None
            assert error.symbol == safe_symbol
            assert error.code == ERROR_CODES.get(symbol, 2000)
            assert error.details is None
            assert error.__cause__ is None
            assert error.__context__ is None
            for text in (
                str(error),
                repr(error),
                repr(error.symbol),
                repr(error.details),
                repr(error.__cause__),
                repr(error.__context__),
            ):
                assert TOKEN not in text
                assert SECRET not in text

    asyncio.run(scenario())


def test_unknown_error_symbol_equal_to_credentials_is_not_echoed() -> None:
    leak = f"{TOKEN}:{SECRET}"

    def handler(request: httpx.Request) -> httpx.Response:
        return _failure(
            409,
            leak,
            message=leak,
            details={"echo": leak},
        )

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(OperatorConflictError) as captured:
                await operator.abort(ROOM_ID)
            error = captured.value
            assert error.status_code == 409
            assert error.symbol is None
            assert error.code == 2000
            assert error.details is None
            assert error.__cause__ is None
            assert error.__context__ is None
            for text in (
                str(error),
                repr(error),
                repr(error.symbol),
                repr(error.details),
                repr(error.__cause__),
                repr(error.__context__),
            ):
                assert TOKEN not in text
                assert SECRET not in text

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("status", "symbol", "error_type"),
    [
        (409, "conflict", OperatorConflictError),
        (404, "not_found", OperatorNotFoundError),
    ],
)
def test_abort_preserves_structured_conflict_and_not_found(
    status: int,
    symbol: str,
    error_type: type[OperatorConflictError] | type[OperatorNotFoundError],
) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _failure(status, symbol, "cannot abort")

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(error_type) as captured:
                await operator.abort(ROOM_ID)
            error = captured.value
            assert error.status_code == status
            assert error.symbol == symbol

    asyncio.run(scenario())


def test_create_response_validation_never_echoes_join_secret() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        payload = _created()
        payload["unexpected"] = "field"
        return _success(payload, 201)

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(AmbiguousCreateError) as captured:
                await operator.create_room(_spec(), b"initial-model")
            error = captured.value
            assert error.details is None
            assert error.__cause__ is None
            assert error.__context__ is None
            assert SECRET not in str(error)
            assert SECRET not in repr(error)
            _assert_error_does_not_leak(error)

    asyncio.run(scenario())


def test_create_malformed_success_hides_untrusted_field_names() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        payload = _created()
        payload[f"{TOKEN}-{SECRET}"] = "unexpected"
        return _success(payload, 201)

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(AmbiguousCreateError) as captured:
                await operator.create_room(_spec(), b"initial-model")
            error = captured.value
            assert error.details is None
            assert error.__cause__ is None
            assert error.__context__ is None
            assert TOKEN not in str(error)
            assert SECRET not in repr(error)
            _assert_error_does_not_leak(error)

    asyncio.run(scenario())


def test_malformed_envelopes_are_protocol_errors() -> None:
    responses = iter(
        [
            httpx.Response(200, text="not json"),
            httpx.Response(200, json={"code": 0, "message": "ok", "data": "wrong"}),
            httpx.Response(200, json={"code": 7, "message": "bad", "data": {}}),
        ]
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return next(responses)

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            for _ in range(3):
                with pytest.raises(OperatorProtocolError):
                    await operator.progress(ROOM_ID)

    asyncio.run(scenario())


def test_error_responses_that_are_not_envelopes_keep_the_status() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(502, text="proxy error")

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(OperatorError) as captured:
                await operator.progress(ROOM_ID)
            assert captured.value.status_code == 502
            assert captured.value.symbol is None

    asyncio.run(scenario())


def test_weights_errors_are_structured() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return _failure(404, "not_found", "最佳轮次模型尚不可用")

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(OperatorNotFoundError) as captured:
                await operator.best_weights(ROOM_ID)
            assert captured.value.status_code == 404
            assert captured.value.symbol == "not_found"

    asyncio.run(scenario())


def test_client_rejects_bad_urls_and_empty_tokens_without_echoing_secrets() -> None:
    with pytest.raises(ValueError, match="http"):
        OperatorClient("federated.test", TOKEN)
    with pytest.raises(ValueError, match="token") as captured:
        OperatorClient(BASE_URL, "   ")
    assert TOKEN not in str(captured.value)


@pytest.mark.parametrize(
    "base_url",
    [
        f"http://{TOKEN}:{SECRET}@federated.test",
        f"http://federated.test?token={TOKEN}&secret={SECRET}",
        f"http://federated.test#{TOKEN}{SECRET}",
        f"http://federated.test/{TOKEN}/{SECRET}",
        "http://@federated.test",
        "https://federated.test:not-a-port/",
        f"http://{TOKEN}:{SECRET}@[::1",
    ],
)
def test_client_rejects_non_origin_urls_without_echoing_url_credentials(
    base_url: str,
) -> None:
    with pytest.raises(ValueError, match="clean") as captured:
        OperatorClient(base_url, TOKEN)
    text = str(captured.value) + repr(captured.value)
    assert TOKEN not in text
    assert SECRET not in text


@pytest.mark.parametrize(
    ("base_url", "expected"),
    [
        ("http://federated.test", "http://federated.test"),
        ("https://federated.test/", "https://federated.test"),
        ("http://127.0.0.1:9317/", "http://127.0.0.1:9317"),
    ],
)
def test_clean_http_origins_are_accepted_with_environment_proxies_disabled(
    base_url: str,
    expected: str,
) -> None:
    async def scenario() -> None:
        async with OperatorClient(base_url, TOKEN) as operator:
            assert operator.base_url == expected
            assert operator._http.trust_env is False

    asyncio.run(scenario())


def test_timeout_is_not_ambiguous_and_does_not_echo_the_room_id() -> None:
    room_id = f"{TOKEN}:{SECRET}"

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out", request=request)

    async def scenario() -> None:
        transport = httpx.MockTransport(handler)
        async with OperatorClient(BASE_URL, TOKEN, transport=transport) as operator:
            with pytest.raises(OperatorError) as captured:
                await operator.progress(room_id)
            error = captured.value
            assert not isinstance(error, AmbiguousCreateError)
            assert error.__cause__ is None
            assert error.__context__ is None
            for text in (
                str(error),
                repr(error),
                repr(error.__cause__),
                repr(error.__context__),
            ):
                assert TOKEN not in text
                assert SECRET not in text

    asyncio.run(scenario())

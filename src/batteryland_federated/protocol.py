"""The client's model of the federated wire protocol.

The separate ``BatteryLand-server`` project owns the authoritative protocol.
This module mirrors the client-facing subset until the server project publishes
its own package:

* success: ``{"code": 0, "message": "ok", "data": ...}``
* failure: ``{"code": <int>, "message": <Chinese>, "data": {"error": <symbol>,
  "details": ...}}``

All request models forbid unknown fields and non-finite numbers.  Error symbols
are stable and listed in :data:`ERRORS`; the numeric ``code`` is the server
project's own, not the platform's.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

# symbol -> (project code, HTTP status, default Chinese message)
ERRORS: dict[str, tuple[int, int, str]] = {
    "invalid_input": (2001, 422, "请求参数无效"),
    "not_found": (2002, 404, "资源不存在"),
    "unauthorized": (2003, 401, "认证失败"),
    "conflict": (2004, 409, "请求与房间当前状态冲突"),
    "model_mismatch": (2005, 409, "客户端模型与服务端参考模型不一致"),
    "invalid_update": (2006, 422, "客户端更新无效"),
    "internal": (2007, 500, "服务端内部错误"),
}

type FailureReason = Literal["join_timeout", "too_few_updates", "aborted", "error"]


class StrictModel(BaseModel):
    """Base class for every request and response model in this project."""

    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Envelope[T](BaseModel):
    """The success envelope."""

    code: Literal[0] = 0
    message: str = "ok"
    data: T


class ErrorData(StrictModel):
    error: str
    details: Any = None


class ErrorEnvelope(StrictModel):
    code: int
    message: str
    data: ErrorData


class SignatureValue(StrictModel):
    """The shape and dtype of one model parameter."""

    shape: list[Annotated[int, Field(ge=0)]]
    dtype: str = Field(min_length=1, max_length=64)


def _clean_name(value: str) -> str:
    name = value.strip()
    if not name:
        raise ValueError("客户端名称不能为空")
    if len(name) > 128:
        raise ValueError("客户端名称不能超过 128 个字符")
    if any(ord(character) < 32 or ord(character) == 127 for character in name):
        raise ValueError("客户端名称不能包含控制字符")
    return name


class JoinRequest(StrictModel):
    """A client asking for a room slot."""

    join_secret: str = Field(min_length=1, max_length=512)
    client_name: str
    signature: dict[str, SignatureValue] = Field(min_length=1)

    @field_validator("client_name")
    @classmethod
    def _validate_name(cls, value: str) -> str:
        return _clean_name(value)


class StrategyWire(StrictModel):
    """A strategy name and its JSON parameters."""

    name: str = Field(min_length=1)
    parameters: dict[str, Any] = Field(default_factory=dict)


class JoinResponse(StrictModel):
    """Everything a client needs to run its half of the strategy."""

    client_id: str
    client_token: str
    rounds: int
    local_epochs: int
    strategy: StrategyWire
    poll_seconds: float


class ContextPayload(StrictModel):
    """A strategy context split into binary tensors and JSON values."""

    tensors: str = ""
    values: dict[str, Any] = Field(default_factory=dict)


class TaskWaiting(StrictModel):
    """No permit or new round yet; poll again."""

    status: Literal["waiting"] = "waiting"


class TaskTrain(StrictModel):
    """A permit to train one round."""

    status: Literal["train"] = "train"
    round: int
    model_version: int
    local_epochs: int
    remaining_seconds: float
    context: ContextPayload


class TaskCompleted(StrictModel):
    """The room finished every round."""

    status: Literal["completed"] = "completed"
    best_round: int | None = None


class TaskFailed(StrictModel):
    """The room stopped before finishing."""

    status: Literal["failed"] = "failed"
    reason: FailureReason
    detail: str = ""


type TaskResponse = Annotated[
    TaskWaiting | TaskTrain | TaskCompleted | TaskFailed,
    Field(discriminator="status"),
]


class UpdateMeta(StrictModel):
    """The JSON part of a client's upload; weights travel in the file part."""

    samples: int = Field(gt=0)
    metrics: dict[str, float] = Field(default_factory=dict)
    context: ContextPayload = Field(default_factory=ContextPayload)


class UpdateResponse(StrictModel):
    accepted: bool = True
    round: int

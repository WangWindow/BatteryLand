"""Framework-free rules for a federated experiment's room settings.

A federated experiment names the settings the server room owner applies: how
many clients must join, the aggregation strategy, the number of rounds and the
local training epochs each client runs per round.  The experiment names no
dataset; every client chooses its own logical dataset when it joins.

The provider owns the strategy list and each strategy's JSON Schema.  This
module owns the envelope declaration an editor renders, the strict parsing used
by save and start, and the limitation codes the validation response carries.
It imports no training framework.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

from batteryland.common.errors import DomainError
from batteryland.common.types import Record
from batteryland.providers.federated import FederatedStrategySupport, FederatedSupport

UNSUPPORTED = "federated_unsupported"
SETTINGS_MISSING = "federated_settings_missing"
SETTINGS_UNEXPECTED = "federated_settings_unexpected"
PARAMETERS_INVALID = "federated_parameters_invalid"
STRATEGY_UNKNOWN = "federated_strategy_unknown"
STRATEGY_PARAMETERS_INVALID = "federated_strategy_parameters_invalid"
ROUNDS_INVALID = "federated_rounds_invalid"
LOCAL_EPOCHS_INVALID = "federated_local_epochs_invalid"
EXPECTED_CLIENTS_INVALID = "federated_expected_clients_invalid"
SPLIT_NOT_ALLOWED = "federated_split_not_allowed"

SETTINGS_FIELDS = frozenset({"expected_clients", "rounds", "local_epochs", "strategy"})


@dataclass(frozen=True, slots=True)
class Limitation:
    code: str
    message: str

    def as_detail(self) -> Record:
        return {"code": self.code, "message": self.message}


@dataclass(frozen=True, slots=True)
class RoomSettings:
    """The validated server room settings from ``batteryland.federated``."""

    expected_clients: int
    rounds: int
    local_epochs: int
    strategy: str
    parameters: Record

    def as_record(self) -> Record:
        return {
            "expected_clients": self.expected_clients,
            "rounds": self.rounds,
            "local_epochs": self.local_epochs,
            "strategy": {"name": self.strategy, "parameters": dict(self.parameters)},
        }


@dataclass(frozen=True, slots=True)
class FederatedValidation:
    settings: RoomSettings | None
    limitations: tuple[Limitation, ...] = field(default_factory=tuple)

    @property
    def supported(self) -> bool:
        return self.settings is not None and not self.limitations


def settings_schema() -> dict:
    """Return the JSON Schema of ``batteryland.federated`` an editor renders."""
    return {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "title": "服务端房间设置",
        "description": (
            "创建房间时交给联邦服务端、由服务端执行的设置：聚合策略、轮数、"
            "每个客户端每轮的本地训练轮数、需要加入的客户端数量。"
            "实验里不写数据集，每个客户端加入时自己选择。"
        ),
        "type": "object",
        "required": ["expected_clients", "rounds", "local_epochs", "strategy"],
        "additionalProperties": False,
        "properties": {
            "expected_clients": {
                "type": "integer",
                "minimum": 2,
                "description": "需要加入的客户端数量；全部加入后服务端才开始下发任务。",
            },
            "rounds": {
                "type": "integer",
                "minimum": 1,
                "description": "联邦轮数：所有客户端各训练一次、服务端聚合一次，记为一轮。",
            },
            "local_epochs": {
                "type": "integer",
                "minimum": 1,
                "description": "每一轮里每个客户端在自己的数据集上训练的轮数。",
            },
            "strategy": {
                "type": "object",
                "description": "聚合策略，由服务端执行。",
                "required": ["name"],
                "additionalProperties": False,
                "properties": {
                    "name": {"type": "string", "minLength": 1, "description": "策略名称"},
                    "parameters": {"type": "object", "description": "策略参数"},
                },
            },
        },
    }


def _positive_int(value: object, minimum: int = 1) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value < minimum:
        return None
    return value


def _schema_error(value: object, schema: Record, path: str) -> str | None:
    """Validate the small JSON Schema subset strategies use for parameters.

    Supported keywords: ``type`` (object/string/integer/number/boolean/array),
    ``enum``, ``minimum``, ``maximum``, ``exclusiveMinimum``, ``exclusiveMaximum``,
    ``properties``, ``required`` and ``additionalProperties: false``.  The
    plugin's schemas intentionally stay within this subset so the backend needs
    no third-party validator.
    """
    expected = schema.get("type")
    if expected == "object":
        if not isinstance(value, dict):
            return f"{path} must be an object"
        properties = schema.get("properties")
        properties = properties if isinstance(properties, dict) else {}
        for name in schema.get("required", []):
            if name not in value:
                return f"{path}.{name} is required"
        if schema.get("additionalProperties") is False:
            unknown = sorted(set(value) - set(properties))
            if unknown:
                return f"{path} has unknown fields: {', '.join(unknown)}"
        for name, child in value.items():
            child_schema = properties.get(name)
            if isinstance(child_schema, dict):
                problem = _schema_error(child, child_schema, f"{path}.{name}")
                if problem is not None:
                    return problem
        return None
    if expected == "string":
        if not isinstance(value, str):
            return f"{path} must be a string"
    elif expected == "integer":
        if isinstance(value, bool) or not isinstance(value, int):
            return f"{path} must be an integer"
    elif expected == "number":
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            return f"{path} must be a number"
        if not math.isfinite(float(value)):
            return f"{path} must be finite"
    elif expected == "boolean":
        if not isinstance(value, bool):
            return f"{path} must be a boolean"
    elif expected == "array":
        if not isinstance(value, list):
            return f"{path} must be an array"
    enum = schema.get("enum")
    if isinstance(enum, list) and value not in enum:
        return f"{path} must be one of: {', '.join(map(str, enum))}"
    if expected in {"integer", "number"} and isinstance(value, (int, float)):
        minimum = schema.get("minimum")
        if isinstance(minimum, (int, float)) and value < minimum:
            return f"{path} must be at least {minimum}"
        maximum = schema.get("maximum")
        if isinstance(maximum, (int, float)) and value > maximum:
            return f"{path} must be at most {maximum}"
        exclusive_minimum = schema.get("exclusiveMinimum")
        if isinstance(exclusive_minimum, (int, float)) and value <= exclusive_minimum:
            return f"{path} must be greater than {exclusive_minimum}"
        exclusive_maximum = schema.get("exclusiveMaximum")
        if isinstance(exclusive_maximum, (int, float)) and value >= exclusive_maximum:
            return f"{path} must be less than {exclusive_maximum}"
    return None


def _declared_strategy(support: FederatedSupport, name: str) -> FederatedStrategySupport | None:
    wanted = name.casefold()
    return next((item for item in support.strategies if item.name.casefold() == wanted), None)


def _parse_settings(
    value: object,
    support: FederatedSupport | None,
    limitations: list[Limitation],
) -> RoomSettings | None:
    if not isinstance(value, dict):
        limitations.append(
            Limitation(PARAMETERS_INVALID, "batteryland.federated must be an object")
        )
        return None
    unknown = sorted(set(value) - SETTINGS_FIELDS)
    if unknown:
        limitations.append(
            Limitation(
                PARAMETERS_INVALID,
                f"batteryland.federated has unknown fields: {', '.join(unknown)}",
            )
        )

    expected_clients = _positive_int(value.get("expected_clients"), 2)
    if expected_clients is None:
        limitations.append(
            Limitation(
                EXPECTED_CLIENTS_INVALID,
                "batteryland.federated.expected_clients must be an integer of at least 2",
            )
        )
    rounds = _positive_int(value.get("rounds"))
    if rounds is None:
        limitations.append(
            Limitation(
                ROUNDS_INVALID,
                "batteryland.federated.rounds must be a positive integer",
            )
        )
    local_epochs = _positive_int(value.get("local_epochs"))
    if local_epochs is None:
        limitations.append(
            Limitation(
                LOCAL_EPOCHS_INVALID,
                "batteryland.federated.local_epochs must be a positive integer",
            )
        )

    strategy = value.get("strategy")
    selected: FederatedStrategySupport | None = None
    canonical = ""
    parameters: object = None
    if not isinstance(strategy, dict):
        limitations.append(
            Limitation(
                STRATEGY_UNKNOWN,
                "batteryland.federated.strategy must be an object with a name",
            )
        )
    else:
        strategy_unknown = set(strategy) - {"name", "parameters"}
        if strategy_unknown:
            limitations.append(
                Limitation(
                    PARAMETERS_INVALID,
                    "batteryland.federated.strategy has unknown fields: "
                    + ", ".join(sorted(strategy_unknown)),
                )
            )
        name = strategy.get("name")
        parameters = strategy.get("parameters", {})
        if not isinstance(name, str) or not name.strip():
            limitations.append(
                Limitation(
                    STRATEGY_UNKNOWN,
                    "batteryland.federated.strategy.name must be a non-empty string",
                )
            )
        else:
            canonical = name.casefold()
            if support is not None:
                selected = _declared_strategy(support, name)
                if selected is None:
                    limitations.append(
                        Limitation(
                            STRATEGY_UNKNOWN,
                            f"Unknown federated strategy: {name!r}",
                        )
                    )
        if not isinstance(parameters, dict):
            limitations.append(
                Limitation(
                    STRATEGY_PARAMETERS_INVALID,
                    "batteryland.federated.strategy.parameters must be an object",
                )
            )
        elif selected is not None:
            problem = _schema_error(
                parameters,
                selected.parameters,
                "batteryland.federated.strategy.parameters",
            )
            if problem is not None:
                limitations.append(
                    Limitation(
                        STRATEGY_PARAMETERS_INVALID,
                        f"Invalid parameters for federated strategy {selected.name!r}: {problem}",
                    )
                )
        if selected is not None:
            canonical = selected.name

    if limitations:
        return None
    assert expected_clients is not None and rounds is not None and local_epochs is not None
    assert isinstance(parameters, dict)
    return RoomSettings(
        expected_clients=expected_clients,
        rounds=rounds,
        local_epochs=local_epochs,
        strategy=canonical,
        parameters=parameters,
    )


def _has_federated_settings(envelope: Record | None) -> bool:
    return isinstance(envelope, dict) and "federated" in envelope


def _empty_task_params(config: Record) -> bool:
    task = config.get("task")
    if not isinstance(task, dict):
        return False
    if "params" not in task:
        return True
    return isinstance(task["params"], dict) and not task["params"]


def validate(
    config: Record,
    envelope: Record | None,
    support: FederatedSupport | None,
    task_kind: str | None,
) -> FederatedValidation:
    """Validate the federated rules for one parsed experiment document.

    The room settings are required on the federated task and rejected on every
    other task.  A federated task binds no split and carries no ``task.params``.
    """
    limitations: list[Limitation] = []
    if task_kind != "federated":
        if _has_federated_settings(envelope):
            limitations.append(
                Limitation(
                    SETTINGS_UNEXPECTED,
                    "batteryland.federated is only allowed on the federated training task",
                )
            )
        return FederatedValidation(None, tuple(limitations))

    assert envelope is None or isinstance(envelope, dict)
    if isinstance(envelope, dict) and "split" in envelope:
        limitations.append(
            Limitation(
                SPLIT_NOT_ALLOWED,
                "A federated experiment does not bind batteryland.split",
            )
        )
    settings: RoomSettings | None = None
    if not _has_federated_settings(envelope):
        limitations.append(
            Limitation(
                SETTINGS_MISSING,
                "Federated training requires batteryland.federated",
            )
        )
    else:
        assert envelope is not None
        settings = _parse_settings(envelope["federated"], support, limitations)
    if not _empty_task_params(config):
        limitations.append(
            Limitation(
                PARAMETERS_INVALID,
                "The federated task takes no task.params; put the room settings in "
                "batteryland.federated",
            )
        )
    if support is None:
        limitations.append(
            Limitation(
                UNSUPPORTED,
                "This provider has no federated training runner",
            )
        )
    if limitations:
        return FederatedValidation(None, tuple(limitations))
    return FederatedValidation(settings)


def require_settings(config: Record, envelope: Record | None) -> RoomSettings:
    """Parse the room settings strictly for save and start.

    The provider's strategy list is not consulted here: the signed validation
    receipt already binds the exact config text that named the strategy.
    """
    limitations: list[Limitation] = []
    if not _has_federated_settings(envelope):
        raise _strict_error(SETTINGS_MISSING, "Federated training requires batteryland.federated")
    assert envelope is not None
    if "split" in envelope:
        raise _strict_error(
            SPLIT_NOT_ALLOWED, "A federated experiment does not bind batteryland.split"
        )
    if not _empty_task_params(config):
        raise _strict_error(
            PARAMETERS_INVALID,
            "The federated task takes no task.params; put the room settings in "
            "batteryland.federated",
        )
    settings = _parse_settings(envelope["federated"], None, limitations)
    if settings is None:
        limitation = limitations[0]
        raise _strict_error(limitation.code, limitation.message)
    return settings


def _strict_error(code: str, message: str) -> DomainError:
    return DomainError("invalid_input", message, details={"code": code})


def room_settings(envelope: Record | None) -> Record | None:
    """Return the normalised room settings of a stored document, if valid."""
    if not _has_federated_settings(envelope):
        return None
    assert envelope is not None
    limitations: list[Limitation] = []
    settings = _parse_settings(envelope["federated"], None, limitations)
    return settings.as_record() if settings is not None and not limitations else None


def round_total(envelope: Record | None) -> int | None:
    """Return the round count an envelope declares, if it declares a valid one."""
    federated = envelope.get("federated") if isinstance(envelope, dict) else None
    rounds = federated.get("rounds") if isinstance(federated, dict) else None
    return _positive_int(rounds)

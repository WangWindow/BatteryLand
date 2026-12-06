"""Framework-free rules for the federated task's ``task.params``.

The provider owns the strategy list and each strategy's JSON Schema; this
module only parses the experiment config, validates the selected strategy's
parameters against that schema and turns every problem into a limitation code
the existing validation response already knows how to carry.  It imports no
training framework.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

from batteryland.db.contracts import Record
from batteryland.provider.federated import FederatedStrategySupport, FederatedSupport

UNSUPPORTED = "federated_unsupported"
PARAMETERS_INVALID = "federated_parameters_invalid"
STRATEGY_UNKNOWN = "federated_strategy_unknown"
STRATEGY_PARAMETERS_INVALID = "federated_strategy_parameters_invalid"
ROUNDS_INVALID = "federated_rounds_invalid"
LOCAL_EPOCHS_INVALID = "federated_local_epochs_invalid"


@dataclass(frozen=True, slots=True)
class Limitation:
    code: str
    message: str

    def as_detail(self) -> Record:
        return {"code": self.code, "message": self.message}


@dataclass(frozen=True, slots=True)
class FederatedParameters:
    """The validated algorithm and round parameters from ``task.params``."""

    strategy: str
    parameters: Record
    rounds: int
    local_epochs: int

    def as_config(self) -> Record:
        return {
            "strategy": {"name": self.strategy, "parameters": self.parameters},
            "rounds": self.rounds,
            "local_epochs": self.local_epochs,
        }


@dataclass(frozen=True, slots=True)
class FederatedValidation:
    parameters: FederatedParameters | None
    limitations: tuple[Limitation, ...] = field(default_factory=tuple)

    @property
    def supported(self) -> bool:
        return self.parameters is not None and not self.limitations


def task_parameters(config: Record) -> Record | None:
    """Return the task's parameter mapping, or ``None`` when it is not an object."""
    task = config.get("task")
    params = task.get("params") if isinstance(task, dict) else None
    return params if isinstance(params, dict) else None


def _positive_int(value: object) -> int | None:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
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


def _strategy(support: FederatedSupport, name: object) -> FederatedStrategySupport | None:
    if not isinstance(name, str) or not name.strip():
        return None
    wanted = name.casefold()
    return next((item for item in support.strategies if item.name.casefold() == wanted), None)


def validate(config: Record, support: FederatedSupport | None) -> FederatedValidation:
    """Validate ``task.params`` against the provider's declared federated support."""
    if support is None:
        return FederatedValidation(
            None,
            (Limitation(UNSUPPORTED, "This provider has no federated training runner"),),
        )
    params = task_parameters(config)
    if params is None:
        return FederatedValidation(
            None,
            (
                Limitation(
                    PARAMETERS_INVALID,
                    "Federated training requires task.params with a strategy, rounds "
                    "and local_epochs",
                ),
            ),
        )
    limitations: list[Limitation] = []
    unknown = set(params) - {"strategy", "rounds", "local_epochs"}
    if unknown:
        limitations.append(
            Limitation(
                PARAMETERS_INVALID,
                f"task.params has unknown fields: {', '.join(sorted(unknown))}",
            )
        )
    strategy = params.get("strategy")
    if isinstance(strategy, dict):
        strategy_unknown = set(strategy) - {"name", "parameters"}
        if strategy_unknown:
            limitations.append(
                Limitation(
                    PARAMETERS_INVALID,
                    "task.params.strategy has unknown fields: "
                    + ", ".join(sorted(strategy_unknown)),
                )
            )
    if not isinstance(strategy, dict):
        limitations.append(Limitation(PARAMETERS_INVALID, "task.params.strategy must be an object"))
        selected = None
        strategy_parameters: object = None
    else:
        selected = _strategy(support, strategy.get("name"))
        strategy_parameters = strategy.get("parameters", {})
        if selected is None:
            limitations.append(
                Limitation(
                    STRATEGY_UNKNOWN,
                    f"Unknown federated strategy: {strategy.get('name')!r}",
                )
            )
    if selected is not None:
        if not isinstance(strategy_parameters, dict):
            limitations.append(
                Limitation(
                    STRATEGY_PARAMETERS_INVALID,
                    "task.params.strategy.parameters must be an object",
                )
            )
        else:
            problem = _schema_error(
                strategy_parameters, selected.parameters, "task.params.strategy.parameters"
            )
            if problem is not None:
                limitations.append(
                    Limitation(
                        STRATEGY_PARAMETERS_INVALID,
                        f"Invalid parameters for federated strategy {selected.name!r}: {problem}",
                    )
                )
    rounds = params.get("rounds")
    normalized_rounds = _positive_int(rounds)
    if normalized_rounds is None:
        limitations.append(
            Limitation(ROUNDS_INVALID, "task.params.rounds must be a positive integer")
        )
    local_epochs = params.get("local_epochs")
    normalized_local_epochs = _positive_int(local_epochs)
    if normalized_local_epochs is None:
        limitations.append(
            Limitation(
                LOCAL_EPOCHS_INVALID,
                "task.params.local_epochs must be a positive integer",
            )
        )
    if limitations or selected is None or not isinstance(strategy_parameters, dict):
        return FederatedValidation(None, tuple(limitations))
    assert normalized_rounds is not None and normalized_local_epochs is not None
    return FederatedValidation(
        FederatedParameters(
            strategy=selected.name,
            parameters=strategy_parameters,
            rounds=normalized_rounds,
            local_epochs=normalized_local_epochs,
        )
    )


def round_total(config: Record) -> int | None:
    """Return the configured federated round count, if the config declares one."""
    value = (task_parameters(config) or {}).get("rounds")
    return _positive_int(value)

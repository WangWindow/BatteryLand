"""SCAFFOLD: per-client control variates that correct client drift.

Each client keeps a control variate ``c_i`` and the server keeps ``c``.  The
local update is corrected every step with ``c - c_i`` in gradient space; here
the same correction is expressed as the linear loss term
``sum((c - c_i) * w)``, whose gradient is exactly ``c - c_i``.  After the
local steps the client reports its new variate, and the server moves ``c`` by
the mean of the clients' variate deltas.

The server never sends another client's variate: ``client_context`` returns only
the server variate and the requesting client's own variate.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from copy import deepcopy
from typing import Any

from batteryland_federated.contract import (
    AggregateResult,
    ClientUpdate,
    LocalSession,
    LocalTrainingResult,
    Parameters,
    Record,
    StrategyState,
)
from batteryland_federated.strategies.base import (
    as_like,
    cast_like,
    client_name,
    clone_map,
    cpu,
    is_floating,
    scalar,
    weighted_average,
    zeros_like,
)


def _positive(value: object, label: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"SCAFFOLD 的 {label} 必须是数字")
    result = float(value)
    if not math.isfinite(result) or result <= 0:
        raise ValueError(f"SCAFFOLD 的 {label} 必须是有限正数")
    return result


def _zero_controls(parameters: Parameters) -> dict[str, Any]:
    """Zero variates for the floating-point entries of a state mapping."""
    return {name: zeros_like(value) for name, value in parameters.items() if is_floating(value)}


def _local_learning_rate(config: Record) -> float:
    """Read the local optimizer's nominal learning rate from the run config.

    A scheduler may vary the actual step size; the variate denominator uses the
    nominal value, as the reference implementation does with its fixed local
    learning rate.
    """
    direct = config.get("local_learning_rate")
    if direct is not None:
        return _positive(direct, "local learning rate")
    framework = config.get("framework")
    if not isinstance(framework, Mapping):
        raise ValueError("SCAFFOLD 需要实验配置中的本地学习率")
    optimizers = framework.get("optimizers")
    specs = optimizers if isinstance(optimizers, list) else [optimizers]
    for spec in specs:
        if not isinstance(spec, Mapping):
            continue
        params = spec.get("params")
        if isinstance(params, Mapping) and "lr" in params:
            return _positive(params["lr"], "local learning rate (optimizers.params.lr)")
    raise ValueError("SCAFFOLD 需要实验配置中的 optimizers.params.lr")


class ScaffoldServer:
    """SCAFFOLD with textbook client and server control variates."""

    def __init__(self, scaffold_server_lr: float = 1.0) -> None:
        self.server_lr = _positive(scaffold_server_lr, "scaffold_server_lr")

    def initialize(
        self,
        parameters: Parameters,
        clients: Sequence[Any],
        config: Record,
    ) -> StrategyState:
        names = [client.name for client in clients]
        if not names:
            raise ValueError("SCAFFOLD 至少需要一个客户端")
        if len(set(names)) != len(names):
            raise ValueError("SCAFFOLD 的客户端名称必须唯一")
        server_control = _zero_controls(parameters)
        return {
            "parameters": clone_map(parameters),
            "server_control": server_control,
            "client_controls": {name: clone_map(server_control) for name in names},
        }

    def client_context(self, state: StrategyState, client: Any) -> StrategyState:
        server_control = state.get("server_control")
        if not isinstance(server_control, Mapping):
            raise ValueError("SCAFFOLD 状态缺少服务器控制变量")
        client_controls = state.get("client_controls")
        if not isinstance(client_controls, Mapping):
            raise ValueError("SCAFFOLD 状态缺少客户端控制变量")
        stored = client_controls.get(client.name)
        if not isinstance(stored, Mapping):
            stored = _zero_controls(server_control)
        return {
            "server_control": clone_map(server_control),
            "client_control": clone_map(stored),
        }

    def aggregate(
        self,
        updates: Sequence[ClientUpdate],
        state: StrategyState,
        config: Record,
    ) -> AggregateResult:
        base = state.get("parameters")
        if not isinstance(base, Mapping):
            raise ValueError("SCAFFOLD 状态缺少轮次开始的全局参数")
        server_control = state.get("server_control")
        if not isinstance(server_control, Mapping):
            raise ValueError("SCAFFOLD 状态缺少服务器控制变量")
        client_controls = state.get("client_controls")
        if not isinstance(client_controls, Mapping) or not client_controls:
            raise ValueError("SCAFFOLD 状态缺少客户端控制变量")

        averaged = weighted_average(updates)
        missing = sorted(set(base) - set(averaged))
        if missing:
            raise ValueError(f"SCAFFOLD 客户端参数名与全局模型不一致；缺少={missing}")

        next_parameters: dict[str, Any] = {}
        for key, base_value in base.items():
            target = averaged[key]
            if is_floating(base_value):
                base_value = cpu(base_value)
                next_parameters[key] = base_value + self.server_lr * (cpu(target) - base_value)
            else:
                next_parameters[key] = cast_like(base_value, target)

        accumulators = {key: zeros_like(value) for key, value in server_control.items()}
        next_client_controls = dict(client_controls)
        for update in updates:
            reported = update.state.get("client_control")
            if not isinstance(reported, Mapping):
                raise ValueError(f"SCAFFOLD 客户端 {update.client!r} 没有上报控制变量")
            previous = client_controls.get(update.client)
            if not isinstance(previous, Mapping):
                previous = {key: zeros_like(value) for key, value in accumulators.items()}
            for key, accumulator in accumulators.items():
                if key not in reported or key not in previous:
                    continue
                accumulators[key] = accumulator + (cpu(reported[key]) - cpu(previous[key]))
            next_client_controls[update.client] = clone_map(reported)

        client_count = float(len(client_controls))
        next_server_control = {
            key: cpu(value) + accumulators[key] / client_count
            for key, value in server_control.items()
        }
        return AggregateResult(
            parameters=next_parameters,
            state={
                "parameters": clone_map(next_parameters),
                "server_control": next_server_control,
                "client_controls": next_client_controls,
            },
        )

    def save_state(self, state: StrategyState) -> Record:
        return deepcopy(dict(state))

    def load_state(self, payload: Record) -> StrategyState:
        return deepcopy(dict(payload))


class ScaffoldClient:
    """Local SCAFFOLD steps and the client's next control variate."""

    def __init__(self, scaffold_server_lr: float = 1.0) -> None:
        # The client does not use the server step size, but accepting it keeps
        # both halves built from one parameter mapping.
        _positive(scaffold_server_lr, "scaffold_server_lr")

    def start(
        self,
        context: StrategyState,
        global_parameters: Parameters,
        config: Record,
    ) -> LocalSession:
        server_control = context.get("server_control")
        if not isinstance(server_control, Mapping):
            raise ValueError("SCAFFOLD 客户端上下文缺少服务器控制变量")
        client_control = context.get("client_control")
        if not isinstance(client_control, Mapping):
            raise ValueError("SCAFFOLD 客户端上下文缺少客户端控制变量")
        local_learning_rate = _local_learning_rate(config)
        session = LocalSession()

        def correction(
            parameters: Parameters,
            global_parameters: Parameters,
            loss: Any,
        ) -> Any:
            session.state["steps"] = int(session.state["steps"]) + 1
            session.state["original_loss"] = float(session.state["original_loss"]) + scalar(loss)
            adjustment: Any = None
            for key, value in parameters.items():
                server = server_control.get(key)
                client = client_control.get(key)
                if server is None or client is None:
                    continue
                difference = as_like(value, server - client)
                term = (difference * value).sum()
                adjustment = term if adjustment is None else adjustment + term
            return loss if adjustment is None else loss + adjustment

        session.objective = correction
        session.state.update(
            {
                "steps": 0,
                "original_loss": 0.0,
                "local_learning_rate": local_learning_rate,
            }
        )
        return session

    def finish(
        self,
        session: LocalSession,
        result: LocalTrainingResult,
        context: StrategyState,
        global_parameters: Parameters,
        config: Record,
    ) -> ClientUpdate:
        client_control = context.get("client_control")
        if not isinstance(client_control, Mapping):
            raise ValueError("SCAFFOLD 客户端上下文缺少客户端控制变量")
        server_control = context.get("server_control")
        if not isinstance(server_control, Mapping):
            raise ValueError("SCAFFOLD 客户端上下文缺少服务器控制变量")
        steps = int(session.state.get("steps", 0))
        original_loss = float(session.state.get("original_loss", 0.0))
        stored_learning_rate = session.state.get("local_learning_rate")
        local_learning_rate = (
            float(stored_learning_rate)
            if stored_learning_rate is not None
            else _local_learning_rate(config)
        )

        next_control = clone_map(client_control)
        if steps > 0:
            denominator = float(steps) * local_learning_rate
            for key, old_value in client_control.items():
                if key not in global_parameters or key not in result.parameters:
                    continue
                if not is_floating(old_value):
                    continue
                round_start = cpu(global_parameters[key])
                local_result = as_like(round_start, result.parameters[key])
                difference = round_start - local_result
                update = as_like(old_value, difference / denominator)
                next_control[key] = old_value - as_like(old_value, server_control[key]) + update
        metrics = (
            {**result.metrics, "loss": original_loss / steps} if steps else dict(result.metrics)
        )
        return ClientUpdate(
            client=client_name(config),
            parameters=result.parameters,
            samples=result.samples,
            metrics=metrics,
            state={"client_control": next_control},
        )


def create(parameters: Record) -> tuple[ScaffoldServer, ScaffoldClient]:
    """Build both halves from one already-validated parameter mapping."""
    server_lr = parameters.get("scaffold_server_lr", 1.0)
    return ScaffoldServer(scaffold_server_lr=server_lr), ScaffoldClient(
        scaffold_server_lr=server_lr
    )

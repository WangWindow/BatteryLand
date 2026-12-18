"""Flower aggregation and run-local client corrections for EOL models."""

from collections.abc import Callable, Iterator
from contextlib import contextmanager

import torch
from flwr.serverapp.strategy import (
    FedAdagrad,
    FedAdam,
    FedAvg,
    FedAvgM,
    FedProx,
    FedYogi,
)
from torch import nn
from torch.optim import Optimizer

Correction = Callable[[Optimizer], None]
Tensors = dict[str, torch.Tensor]


def strategy_for(config: dict, count: int) -> FedAvg:
    """Use Flower's server implementations with every participant selected."""
    kind = config["federated_strategy"]
    params = config.get("strategy_parameters", {})
    nodes = dict(
        fraction_train=1.0,
        fraction_evaluate=1.0,
        min_train_nodes=count,
        min_evaluate_nodes=count,
        min_available_nodes=count,
        weighted_by_key="num-examples",
    )
    if kind == "FedAvg":
        return FedAvg(**nodes)
    if kind == "FedProx":
        return FedProx(proximal_mu=params["mu"], **nodes)
    if kind == "SCAFFOLD":
        return FedAvgM(
            server_learning_rate=params.get("scaffold_server_lr", 1.0), **nodes
        )
    if kind != "FedOpt":
        raise ValueError("Unknown federation strategy")
    optimizer = params.get("server_optimizer", "yogi")
    rate = params.get("server_lr", 0.01)
    beta = params.get("server_beta1", 0.9)
    if optimizer == "sgd":
        return FedAvgM(server_learning_rate=rate, server_momentum=beta, **nodes)
    step = dict(
        eta=rate,
        eta_l=config["learning_rate"],
        tau=params.get("server_tau", 0.01),
    )
    if optimizer == "adagrad":
        return FedAdagrad(**nodes, **step)
    impl = {"yogi": FedYogi, "adam": FedAdam}[optimizer]
    return impl(
        **nodes, **step, beta_1=beta, beta_2=params.get("server_beta2", 0.99)
    )


def proximal(model: nn.Module, mu: float) -> Correction | None:
    if not mu:
        return None
    start = {
        p: p.detach().clone() for p in model.parameters() if p.requires_grad
    }

    @torch.no_grad()
    def correct(_: Optimizer) -> None:
        # Gradient of mu/2 times the squared distance to the round start.
        for p, base in start.items():
            if p.grad is not None:
                p.grad.add_(p - base, alpha=mu)

    return correct


class ControlVariates:
    """SCAFFOLD option II. Share only the previous round's global control."""

    def __init__(self):
        self.global_control: Tensors = {}
        self.local: dict[int, Tensors] = {}

    @contextmanager
    def round(self, node: int, model: nn.Module) -> Iterator[Correction]:
        parameters = {
            name: p for name, p in model.named_parameters() if p.requires_grad
        }
        start = {name: p.detach().clone() for name, p in parameters.items()}
        local = self.local.setdefault(node, {})
        direction = {
            name: self.global_control[name] - local[name] for name in local
        }
        rates = {p: 0.0 for p in parameters.values()}

        @torch.no_grad()
        def correct(optimizer: Optimizer) -> None:
            # Accumulate the actual step sizes, including scheduled rates.
            for group in optimizer.param_groups:
                rate = float(group["lr"])
                for p in group["params"]:
                    if p in rates and p.grad is not None:
                        rates[p] += rate
            for name, delta in direction.items():
                grad = parameters[name].grad
                if grad is not None:
                    grad.add_(delta)

        yield correct
        # c_i' = c_i - c + (x_global - x_local) / sum(step sizes).
        for name, p in parameters.items():
            if rates[p] > 0:
                value = (start[name] - p.detach()) / rates[p]
                if name in direction:
                    value.sub_(direction[name])
                if not torch.isfinite(value).all():
                    raise ValueError("Non-finite SCAFFOLD control")
                local[name] = value
            elif name not in local:
                local[name] = torch.zeros_like(p)

    @torch.no_grad()
    def aggregate(self) -> None:
        # With full participation the mean of c_i' equals the global update.
        controls = list(self.local.values())
        self.global_control = {
            name: torch.stack([client[name] for client in controls]).mean(0)
            for name in controls[0]
        }

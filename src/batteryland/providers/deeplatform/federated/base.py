"""Shared setup and the local training loop for federated DeepPlatform tasks.

The transitional in-process task and the real client task both run the same
framework components and the same local loop.  This module is the one place
that reads the task type, builds a data factory for one split document and
executes local epochs, so the two tasks cannot drift apart.
"""

from __future__ import annotations

import math
from copy import deepcopy
from pathlib import Path
from typing import Any, cast

import torch  # ty: ignore[unresolved-import]
import yaml
from core.builder.builder import resolve_params
from core.register.registryhub import R
from task.batteryLife_run import BatteryLifeRun as _BatteryLifeRun

from batteryland.provider.federated import Record
from batteryland.providers.deeplatform.federated.config import (
    TASK_TYPE,
    FederatedConfig,
)
from batteryland.providers.deeplatform.federated.config import (
    load as load_federated_config,
)
from batteryland_federated.contract import (
    LocalObjective,
    LocalTrainingResult,
    Parameters,
)

BatteryLifeRun = cast(Any, _BatteryLifeRun)


def require_task_type(config: Record) -> None:
    """Refuse a config whose task is not the federated task type."""
    task = config.get("task")
    declared = task.get("type") if isinstance(task, dict) else None
    if not isinstance(declared, str) or declared.casefold() != TASK_TYPE.casefold():
        raise ValueError(f"Federated runs require task.type = {TASK_TYPE!r}; got {declared!r}")


def check_task_parameters(
    federated: FederatedConfig,
    strategy: Record | None,
    rounds: int | None,
    local_epochs: int | None,
) -> None:
    """Cross-check the framework's ``task.params`` against ``federated.json``.

    ``Frame.check`` binds the task constructor from the config, so a mismatch
    between the two documents must fail before any training starts.
    """
    if strategy is not None:
        if not isinstance(strategy, dict):
            raise ValueError("task.params.strategy must be an object")
        name = strategy.get("name")
        parameters = strategy.get("parameters", {})
        if not isinstance(name, str) or not isinstance(parameters, dict):
            raise ValueError("task.params.strategy requires a name and parameter object")
        if (
            name.casefold() != federated.strategy.name
            or parameters != federated.strategy.parameters
        ):
            raise ValueError("task.params.strategy differs from federated.json")
    if rounds is not None and rounds != federated.rounds:
        raise ValueError("task.params.rounds differs from federated.json")
    if local_epochs is not None and local_epochs != federated.local_epochs:
        raise ValueError("task.params.local_epochs differs from federated.json")


class FederatedRun(BatteryLifeRun):
    """Config loading and split-file data construction shared by both tasks."""

    def __init__(
        self,
        context: Any,
        hook_manager: Any,
        *,
        strategy: Record | None = None,
        rounds: int | None = None,
        local_epochs: int | None = None,
    ) -> None:
        super().__init__(context, hook_manager)
        config_path = Path(self.path) / "config.yaml"
        self.config = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        if not isinstance(self.config, dict):
            raise ValueError("Experiment config must be an object")
        self.federated = load_federated_config(Path(self.path) / "federated.json")
        if self.federated.version != 1:
            raise ValueError("Federated configuration version is unsupported")
        check_task_parameters(self.federated, strategy, rounds, local_epochs)

    def _require_task_type(self) -> None:
        require_task_type(self.config)


def factory_spec(config: Record) -> Record:
    """Return the single data factory component from an experiment config."""
    raw = config.get("datafactory")
    if isinstance(raw, list):
        if len(raw) != 1:
            raise ValueError("Federated runs require exactly one data factory")
        raw = raw[0]
    if not isinstance(raw, dict) or not isinstance(raw.get("type"), str):
        raise ValueError("Federated runs require a datafactory component")
    params = raw.get("params", {})
    if not isinstance(params, dict):
        raise ValueError("datafactory.params must be an object")
    return raw


def build_factory(context: Any, config: Record, split_file: Path) -> Any:
    """Build the configured data factory against one managed split document."""
    spec = factory_spec(config)
    params = deepcopy(spec.get("params") or {})
    params["split_file"] = str(split_file)
    factory = R.datafactory.get(str(spec["type"]))
    try:
        return factory(**resolve_params(params, context))
    except TypeError as exc:
        raise ValueError(
            f"Data factory {spec['type']!r} cannot read a managed split file: {exc}"
        ) from exc


def build_train_loader(context: Any, config: Record, split_file: Path) -> Any:
    """Build one client's training loader from its managed split document."""
    factory = build_factory(context, config, split_file)
    _data, loader = factory.get_dataset_loader("train")
    return loader


def optimizer_learning_rate(config: Record) -> float | None:
    """Return the configured local optimizer's nominal learning rate.

    SCAFFOLD's client half reads the same value from the framework config when
    this convenience property is absent; the remote session forwards it when it
    is available.  ``None`` means no optimizer spec declared a usable ``lr``.
    """
    optimizers = config.get("optimizers")
    specs = optimizers if isinstance(optimizers, list) else [optimizers]
    for spec in specs:
        if not isinstance(spec, dict):
            continue
        params = spec.get("params")
        if not isinstance(params, dict) or "lr" not in params:
            continue
        value = params["lr"]
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            continue
        number = float(value)
        if math.isfinite(number) and number > 0:
            return number
    return None


class LocalTrainer:
    """Run the framework model for one client and one federated round.

    This is the loop the in-process task and the real client worker share: the
    model is reset to the round's global parameters, then the configured
    optimizer, scheduler and loss train for ``local_epochs`` passes over the
    client's loader.  Strategy objectives wrap the batch loss in place.
    """

    def __init__(
        self,
        context: Any,
        name: str,
        loader: Any,
        global_parameters: Parameters,
    ) -> None:
        self.context = context
        self.name = name
        self.loader = loader
        self._global = global_parameters
        self._global_device = {
            parameter: value.to(context.accelerator.device)
            for parameter, value in global_parameters.items()
        }

    @property
    def global_parameters(self) -> Parameters:
        """The round-start parameters, already placed on the training device."""
        return self._global_device

    def train(
        self,
        objective: LocalObjective | None,
        local_epochs: int,
    ) -> LocalTrainingResult:
        """Run local epochs and return CPU parameters, samples and metrics."""
        if local_epochs < 1:
            raise ValueError("local_epochs must be a positive integer")
        if len(self.loader) == 0:
            raise ValueError(
                f"Client {self.name!r} has no full batch; lower batch_size or add training members"
            )
        context = self.context
        model = context.model
        accelerator = context.accelerator
        model.load_state_dict(self._global)
        optimizer = context.optimizer.build()
        scheduler = context.scheduler.build(optimizer, len(self.loader))
        model.train()
        total_loss = 0.0
        batches = 0
        for _epoch in range(local_epochs):
            for batch in self.loader:
                (
                    cycle_curve_data,
                    curve_attn_mask,
                    labels,
                    _life_class,
                    _scaled_life_class,
                    weights,
                    _seen_unseen_ids,
                    _file_names,
                ) = batch
                with accelerator.accumulate(model):
                    optimizer.zero_grad()
                    cycle_curve_data = cycle_curve_data.float().to(accelerator.device)
                    curve_attn_mask = curve_attn_mask.float().to(accelerator.device)
                    labels = labels.float().to(accelerator.device)
                    weights = weights.float().to(accelerator.device)
                    outputs = model(cycle_curve_data, curve_attn_mask)
                    loss = context.loss(outputs, labels)
                    loss = torch.mean(loss * weights)
                    if objective is not None:
                        parameters = dict(model.named_parameters())
                        loss = objective(parameters, self._global_device, loss)
                    total_loss += float(loss.detach())
                    batches += 1
                    accelerator.backward(loss)
                    optimizer.step()
                    scheduler.step()
        parameters = {
            name: value.detach().cpu().clone() for name, value in model.state_dict().items()
        }
        return LocalTrainingResult(
            parameters=parameters,
            samples=len(self.loader.dataset),
            metrics={"loss": total_loss / max(1, batches)},
        )

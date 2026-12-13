"""Shared setup and the local training loop for federated DeepPlatform clients.

The room client task runs the framework components and the one local loop in
this module.  This module is the one place that reads the task type, builds a
data factory for one client's private split document and executes local epochs.
"""

from __future__ import annotations

import json
import math
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

import joblib
import torch  # ty: ignore[unresolved-import]
import yaml
from core.builder.builder import resolve_params
from core.register.registryhub import R
from task.batteryLife_run import BatteryLifeRun as _BatteryLifeRun

from batteryland.providers.deeplatform.federated.config import (
    TASK_TYPE,
    ClientContract,
    load_client_contract,
)
from batteryland.providers.deeplatform.federated.labels import fit_life_scalers
from batteryland.providers.federated import Record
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


class FederatedRun(BatteryLifeRun):
    """Config loading shared by the federated client task."""

    def __init__(self, context: Any, hook_manager: Any) -> None:
        super().__init__(context, hook_manager)
        config_path = Path(self.path) / "config.yaml"
        self.config = yaml.safe_load(config_path.read_text(encoding="utf-8"))
        if not isinstance(self.config, dict):
            raise ValueError("Experiment config must be an object")
        self.contract = load_client_contract(Path(self.path) / "federated.json")

    def _require_task_type(self) -> None:
        require_task_type(self.config)


@dataclass(frozen=True, slots=True)
class StageData:
    """One evaluation stage's dataset object and loader."""

    data: Any
    loader: Any


@dataclass(frozen=True, slots=True)
class ClientData:
    """The private data one client builds from its own split document."""

    split_file: Path
    train_data: Any
    train_loader: Any
    validation: StageData | None
    test: StageData | None
    label_scaler: Any
    life_class_scaler: Any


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
    """Build the configured data factory against one private split document."""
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


def build_client_data(context: Any, config: Record, split_file: Path) -> ClientData:
    """Build the train, validation and test loaders for one client split.

    The label scalers are fitted on the provider's public life-label table, not
    on this client's private training split.  Every client in the room loads the
    same shared table, so the fit is deterministic and each client optimises the
    same target scale.  An empty validation or test list simply reports nothing
    for that stage.
    """
    members = _split_members(split_file)
    factory = build_factory(context, config, split_file)
    label_scaler, life_class_scaler = fit_life_scalers(
        factory.all_file_life_labels,
        factory.life_classes,
    )
    train_data, train_loader = factory.get_dataset_loader(
        "train",
        label_scaler=label_scaler,
        life_class_scaler=life_class_scaler,
    )
    validation = _stage(
        factory,
        "val",
        members["val"],
        label_scaler=label_scaler,
        life_class_scaler=life_class_scaler,
    )
    test = _stage(
        factory,
        "test",
        members["test"],
        label_scaler=label_scaler,
        life_class_scaler=life_class_scaler,
    )
    return ClientData(
        split_file=split_file,
        train_data=train_data,
        train_loader=train_loader,
        validation=validation,
        test=test,
        label_scaler=label_scaler,
        life_class_scaler=life_class_scaler,
    )


def write_client_scalers(checkpoint_path: Path, data: ClientData) -> None:
    """Persist the client's room scalers under the ordinary checkpoint names."""
    target = Path(checkpoint_path)
    target.mkdir(parents=True, exist_ok=True)
    joblib.dump(data.label_scaler, target / "label_scaler")
    joblib.dump(data.life_class_scaler, target / "life_class_scaler")


def _stage(
    factory: Any,
    flag: str,
    members: list[str],
    *,
    label_scaler: Any,
    life_class_scaler: Any,
) -> StageData | None:
    if not members:
        return None
    data, loader = factory.get_dataset_loader(
        flag,
        label_scaler=label_scaler,
        life_class_scaler=life_class_scaler,
    )
    return StageData(data=data, loader=loader)


def _split_members(path: Path) -> dict[str, list[str]]:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError(f"Client split document cannot be read: {path}: {exc}") from None
    if not isinstance(raw, dict) or set(raw) != {"dataset", "train", "val", "test"}:
        raise ValueError(f"Client split document must contain dataset, train, val and test: {path}")
    dataset = raw["dataset"]
    if not isinstance(dataset, str) or not dataset.strip():
        raise ValueError(f"Client split document dataset must be a non-empty string: {path}")
    members: dict[str, list[str]] = {}
    for partition in ("train", "val", "test"):
        value = raw[partition]
        if not isinstance(value, list) or any(
            not isinstance(name, str) or not name for name in value
        ):
            raise ValueError(f"Client split {partition} must contain file names: {path}")
        members[partition] = value
    return members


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

    The model is reset to the round's global parameters, then the configured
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


__all__ = [
    "ClientContract",
    "ClientData",
    "FederatedRun",
    "LocalTrainer",
    "StageData",
    "build_client_data",
    "build_factory",
    "factory_spec",
    "optimizer_learning_rate",
    "require_task_type",
    "write_client_scalers",
]

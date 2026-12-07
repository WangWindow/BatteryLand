"""The federated training task run through DeepPlatform's own Frame pipeline.

The runner registers this class under :data:`TASK_TYPE` before calling
``Frame.run_prepared``.  Frame still owns config parsing, component
construction, hook dispatch, experiment logging (``status.json``,
``train.log``) and the experiment-directory guard.  This task adds only the
federated round loop and the result files the core already knows how to read.
"""

from __future__ import annotations

import json
import math
import os
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

import joblib
import torch  # ty: ignore[unresolved-import]
import yaml
from core.builder.builder import resolve_params
from core.register.registryhub import R
from safetensors.torch import save_file
from task.batteryLife_run import BatteryLifeRun as _BatteryLifeRun

from batteryland.provider.federated import Record
from batteryland.providers.deeplatform.federated.config import (
    TASK_TYPE,
    ClientSpec,
)
from batteryland.providers.deeplatform.federated.config import (
    load as load_federated_config,
)
from batteryland_federated.contract import (
    AggregateResult,
    ClientUpdate,
    FederatedClient,
    LocalObjective,
    LocalTrainingResult,
    Parameters,
    StrategyState,
)
from batteryland_federated.strategies.registry import create_strategy

BatteryLifeRun = cast(Any, _BatteryLifeRun)

_SPLIT_FIELDS = {"dataset", "train", "val", "test"}
_ROUND_DIRECTORY = "rounds"
_TRAIN_SPLIT_FILE = "federated_train.json"
_CLIENTS_FILE = "federated_clients.json"
_SELECTION_RULE = "lowest_validation_mape"


@dataclass(frozen=True, slots=True)
class _Split:
    dataset: str
    train: tuple[str, ...]
    val: tuple[str, ...]
    test: tuple[str, ...]

    def document(self) -> Record:
        return {
            "dataset": self.dataset,
            "train": list(self.train),
            "val": list(self.val),
            "test": list(self.test),
        }


@dataclass(frozen=True, slots=True)
class _ClientData:
    spec: ClientSpec
    loader: Any
    samples: int


class _Evaluation:
    """Evaluate one global parameter mapping and keep test predictions."""

    def __init__(
        self,
        task: FederatedTask,
        model: Any,
        data: Any,
        loader: Any,
        *,
        stage: str,
        return_predictions: bool,
    ) -> None:
        self.task = task
        self.model = model
        self.data = data
        self.loader = loader
        self.stage = stage
        self.return_predictions = return_predictions
        self.predictions: list[Record] = []

    def __call__(self, parameters: Parameters) -> Record:
        self.task._load_parameters(self.model, parameters)
        if self.return_predictions:
            result, predictions = self.task.context.validate.validate(
                self.task.context.accelerator,
                self.model,
                self.data,
                self.loader,
                compute_seen_unseen=True,
                return_predictions=True,
            )
            self.predictions = list(predictions)
            return result
        return self.task.context.validate.validate(
            self.task.context.accelerator,
            self.model,
            self.data,
            self.loader,
            compute_seen_unseen=False,
        )


class _ClientTrainer:
    """Local training against the framework model, optimizer and scheduler."""

    def __init__(
        self,
        task: FederatedTask,
        client: FederatedClient,
        loader: Any,
        global_parameters: Parameters,
    ) -> None:
        self.task = task
        self._client = client
        self.loader = loader
        self._global = global_parameters
        self._global_device = {
            name: value.to(task.context.accelerator.device)
            for name, value in global_parameters.items()
        }

    @property
    def client(self) -> FederatedClient:
        return self._client

    @property
    def global_parameters(self) -> Parameters:
        return self._global_device

    def train(self, objective: LocalObjective | None = None) -> LocalTrainingResult:
        if len(self.loader) == 0:
            raise ValueError(
                f"Client {self._client.name!r} has no full batch; lower batch_size "
                "or add training members"
            )
        context = self.task.context
        model = context.model
        accelerator = context.accelerator
        model.load_state_dict(self._global)
        optimizer = context.optimizer.build()
        scheduler = context.scheduler.build(optimizer, len(self.loader))
        model.train()
        total_loss = 0.0
        batches = 0
        for _epoch in range(self.task.federated.local_epochs):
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


class FederatedTask(BatteryLifeRun):
    """Run rounds of local training, aggregation and shared evaluation.

    ``strategy``, ``rounds`` and ``local_epochs`` are the framework's
    ``task.params`` (validated by :func:`Frame.check`); they must agree with the
    engine contract ``federated.json`` the platform wrote into the run
    directory.  The parameters stay optional so an engine-level runner test can
    prepare only ``federated.json``.
    """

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
        self._check_task_parameters(strategy, rounds, local_epochs)

    def _check_task_parameters(
        self,
        strategy: Record | None,
        rounds: int | None,
        local_epochs: int | None,
    ) -> None:
        if strategy is not None:
            if not isinstance(strategy, dict):
                raise ValueError("task.params.strategy must be an object")
            name = strategy.get("name")
            parameters = strategy.get("parameters", {})
            if not isinstance(name, str) or not isinstance(parameters, dict):
                raise ValueError("task.params.strategy requires a name and parameter object")
            if (
                name.casefold() != self.federated.strategy.name
                or parameters != self.federated.strategy.parameters
            ):
                raise ValueError("task.params.strategy differs from federated.json")
        if rounds is not None and rounds != self.federated.rounds:
            raise ValueError("task.params.rounds differs from federated.json")
        if local_epochs is not None and local_epochs != self.federated.local_epochs:
            raise ValueError("task.params.local_epochs differs from federated.json")

    def run(self) -> None:
        self._require_task_type()
        context = self.context
        accelerator = context.accelerator
        model = context.model
        model.to(accelerator.device)
        self._load_initial_weights(model)

        clients, val, test, label_scaler, life_class_scaler = self._prepare_data()
        server_strategy, client_strategy = create_strategy(
            self.federated.strategy.name, self.federated.strategy.parameters
        )
        run_config = self._strategy_config(clients)
        client_specs = tuple(
            FederatedClient(name=item.spec.name, split_file=str(item.spec.split_file))
            for item in clients
        )
        global_parameters: Parameters = {
            name: value.detach().cpu().clone() for name, value in model.state_dict().items()
        }
        state: StrategyState = server_strategy.initialize(
            global_parameters, client_specs, run_config
        )

        best_mape: float | None = None
        best_round: int | None = None
        best_clients: Record | None = None
        last_clients: Record | None = None
        last_round: int | None = None
        try:
            for round_number in range(1, self.federated.rounds + 1):
                updates: list[ClientUpdate] = []
                for item in clients:
                    client = FederatedClient(
                        name=item.spec.name, split_file=str(item.spec.split_file)
                    )
                    client_config = {**run_config, "client_name": item.spec.name}
                    trainer = _ClientTrainer(
                        self,
                        client,
                        item.loader,
                        global_parameters,
                    )
                    context = server_strategy.client_context(state, client)
                    session = client_strategy.start(
                        context, trainer.global_parameters, client_config
                    )
                    result = trainer.train(session.objective)
                    updates.append(
                        client_strategy.finish(
                            session,
                            result,
                            context,
                            trainer.global_parameters,
                            client_config,
                        )
                    )
                aggregated: AggregateResult = server_strategy.aggregate(updates, state, run_config)
                global_parameters = aggregated.parameters
                state = aggregated.state
                self._load_parameters(model, global_parameters)

                validation = self._evaluation(
                    model, val["data"], val["loader"], stage="validation"
                )(global_parameters)
                test_evaluation = self._evaluation(
                    model,
                    test["data"],
                    test["loader"],
                    stage="test",
                    return_predictions=True,
                )
                test_result = test_evaluation(global_parameters)
                train_result = {"loss": self._round_loss(updates)}
                self.log_epoch_result(
                    accelerator, round_number, train_result, validation, test_result
                )

                round_directory = Path(self.path) / _ROUND_DIRECTORY / f"round-{round_number:04d}"
                self._save_weights(global_parameters, round_directory)
                self._save_bundle(
                    global_parameters,
                    Path(self.checkpoint_path) / "last",
                    label_scaler,
                    life_class_scaler,
                )

                client_metrics = self._client_metrics(
                    round_number, clients, updates, global_parameters
                )
                mape = self._validation_mape(validation)
                if best_mape is None or mape < best_mape:
                    best_mape = mape
                    best_round = round_number
                    best_clients = client_metrics
                    self._save_bundle(
                        global_parameters,
                        Path(self.checkpoint_path) / "best",
                        label_scaler,
                        life_class_scaler,
                    )
                    self.save_best_result(
                        accelerator,
                        round_number,
                        train_result,
                        validation,
                        test_result,
                        test_evaluation.predictions,
                    )
                    self._stamp_selection(Path(self.path) / "best_result.json")

                last_clients = client_metrics
                last_round = round_number
                accelerator.print(
                    f"Federated round {round_number}/{self.federated.rounds}: "
                    f"train_loss={train_result['loss']:.6f} "
                    f"val_mape={mape:.6f} best_round={best_round}"
                )
        finally:
            if last_round is not None:
                self._write_clients(best_round, best_clients, last_round, last_clients)

    # ---- setup ----

    def _require_task_type(self) -> None:
        task = self.config.get("task")
        declared = task.get("type") if isinstance(task, dict) else None
        if not isinstance(declared, str) or declared.casefold() != TASK_TYPE.casefold():
            raise ValueError(f"Federated runs require task.type = {TASK_TYPE!r}; got {declared!r}")

    def _factory_spec(self) -> Record:
        raw = self.config.get("datafactory")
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

    def _build_factory(self, split_file: Path) -> Any:
        spec = self._factory_spec()
        params = deepcopy(spec.get("params") or {})
        params["split_file"] = str(split_file)
        factory = R.datafactory.get(str(spec["type"]))
        try:
            return factory(**resolve_params(params, self.context))
        except TypeError as exc:
            raise ValueError(
                f"Data factory {spec['type']!r} cannot read a managed split file: {exc}"
            ) from exc

    def _prepare_data(
        self,
    ) -> tuple[list[_ClientData], dict[str, Any], dict[str, Any], Any, Any]:
        client_splits = [
            (client, self._read_split(client.split_file)) for client in self.federated.clients
        ]
        val_split = self._read_split(self.federated.val)
        test_split = self._read_split(self.federated.test)
        datasets = {split.dataset for _client, split in client_splits} | {
            val_split.dataset,
            test_split.dataset,
        }
        if len(datasets) != 1:
            raise ValueError(f"Federated split documents disagree on dataset: {sorted(datasets)}")
        dataset = datasets.pop()

        seen: set[str] = set()
        union: list[str] = []
        for client, split in client_splits:
            if not split.train:
                raise ValueError(f"Client {client.name!r} has no training members")
            overlap = seen.intersection(split.train)
            if overlap:
                raise ValueError(
                    f"Client {client.name!r} repeats training members: {sorted(overlap)}"
                )
            seen.update(split.train)
            union.extend(split.train)
        if not val_split.val:
            raise ValueError("The shared validation split has no members")
        if not test_split.test:
            raise ValueError("The shared test split has no members")
        val_members = set(val_split.val)
        test_members = set(test_split.test)
        overlap = val_members.intersection(test_members)
        if overlap:
            raise ValueError(f"Validation and test members overlap: {sorted(overlap)}")
        overlap = (val_members | test_members).intersection(seen)
        if overlap:
            raise ValueError(f"Validation/test members also appear in training: {sorted(overlap)}")

        union_split = _Split(
            dataset=dataset,
            train=tuple(union),
            val=val_split.val,
            test=test_split.test,
        )
        union_path = Path(self.path) / _TRAIN_SPLIT_FILE
        union_path.write_text(
            json.dumps(union_split.document(), ensure_ascii=False) + "\n", encoding="utf-8"
        )

        union_factory = self._build_factory(union_path)
        union_data, _union_loader = union_factory.get_dataset_loader("train")
        label_scaler = union_data.return_label_scaler()
        life_class_scaler = union_data.return_life_class_scaler()
        if label_scaler is None or life_class_scaler is None:
            raise ValueError("The training data factory did not fit the shared scalers")

        clients: list[_ClientData] = []
        for client, _split in client_splits:
            factory = self._build_factory(client.split_file)
            _data, loader = factory.get_dataset_loader(
                "train",
                label_scaler=label_scaler,
                life_class_scaler=life_class_scaler,
            )
            clients.append(_ClientData(spec=client, loader=loader, samples=len(loader.dataset)))

        val_factory = self._build_factory(self.federated.val)
        val_data, val_loader = val_factory.get_dataset_loader(
            "val", label_scaler=label_scaler, life_class_scaler=life_class_scaler
        )
        test_factory = self._build_factory(self.federated.test)
        test_data, test_loader = test_factory.get_dataset_loader(
            "test", label_scaler=label_scaler, life_class_scaler=life_class_scaler
        )
        accelerator = self.context.accelerator
        accelerator.print(
            f"Federated data ready: dataset={dataset}, clients="
            + ", ".join(f"{item.spec.name}:{item.samples}" for item in clients)
            + f", val={len(val_loader.dataset)}, test={len(test_loader.dataset)}"
        )
        return (
            clients,
            {"data": val_data, "loader": val_loader},
            {"data": test_data, "loader": test_loader},
            label_scaler,
            life_class_scaler,
        )

    def _strategy_config(self, clients: list[_ClientData]) -> Record:
        return {
            "rounds": self.federated.rounds,
            "local_epochs": self.federated.local_epochs,
            "selection": self.federated.selection.as_record(),
            "clients": [{"name": item.spec.name, "samples": item.samples} for item in clients],
            "framework": self.config,
        }

    def _evaluation(
        self,
        model: Any,
        data: Any,
        loader: Any,
        *,
        stage: str,
        return_predictions: bool = False,
    ) -> _Evaluation:
        return _Evaluation(
            self,
            model,
            data,
            loader,
            stage=stage,
            return_predictions=return_predictions,
        )

    # ---- data helpers ----

    @staticmethod
    def _read_split(path: Path) -> _Split:
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except OSError as exc:
            raise ValueError(f"Split document cannot be read: {path}") from exc
        except json.JSONDecodeError as exc:
            raise ValueError(f"Split document is not valid JSON: {path}: {exc}") from exc
        if not isinstance(raw, dict) or set(raw) != _SPLIT_FIELDS:
            raise ValueError(f"Split document must contain dataset, train, val and test: {path}")
        dataset = raw["dataset"]
        if not isinstance(dataset, str) or not dataset.strip():
            raise ValueError(f"Split document dataset must be a non-empty string: {path}")
        partitions: dict[str, tuple[str, ...]] = {}
        owners: dict[str, str] = {}
        for partition in ("train", "val", "test"):
            members = raw[partition]
            if not isinstance(members, list) or any(
                not isinstance(name, str)
                or not name.strip()
                or name != name.strip()
                or "\x00" in name
                or "\\" in name
                or Path(name).name != name
                or name in {".", ".."}
                for name in members
            ):
                raise ValueError(f"Split {partition} must contain plain file names: {path}")
            for name in members:
                if name in owners:
                    raise ValueError(
                        f"Split member {name!r} appears in both {owners[name]} and "
                        f"{partition}: {path}"
                    )
                owners[name] = partition
            partitions[partition] = tuple(members)
        return _Split(
            dataset=dataset,
            train=partitions["train"],
            val=partitions["val"],
            test=partitions["test"],
        )

    # ---- model and result helpers ----

    def _load_initial_weights(self, model: Any) -> None:
        path = self.federated.initial_weights
        if path is None:
            return
        suffix = path.suffix.casefold()
        if suffix == ".safetensors":
            from safetensors.torch import load_file

            state = load_file(str(path), device="cpu")
        else:
            value = torch.load(path, map_location="cpu", weights_only=True)
            state = value.get("state_dict", value) if isinstance(value, dict) else value
        if not isinstance(state, dict) or not all(
            isinstance(name, str) and isinstance(value, torch.Tensor)
            for name, value in state.items()
        ):
            raise ValueError("Initial weights must contain a tensor state_dict")
        for prefix in ("module.", "_orig_mod."):
            if state and all(name.startswith(prefix) for name in state):
                state = {name[len(prefix) :]: value for name, value in state.items()}
        model.load_state_dict(state, strict=True)
        self.context.accelerator.print(f"Initial federated weights loaded from {path}")

    @staticmethod
    def _load_parameters(model: Any, parameters: Parameters) -> None:
        model.load_state_dict({name: value for name, value in parameters.items()})

    @staticmethod
    def _save_weights(parameters: Parameters, directory: Path) -> None:
        directory.mkdir(parents=True, exist_ok=True)
        if directory.is_symlink():
            raise ValueError(f"Checkpoint directory is unsafe: {directory}")
        target = directory / "model.safetensors"
        temporary = directory / ".model.safetensors.tmp"
        temporary.unlink(missing_ok=True)
        save_file(
            {name: value.detach().cpu().contiguous() for name, value in parameters.items()},
            str(temporary),
        )
        os.replace(temporary, target)

    def _save_bundle(
        self,
        parameters: Parameters,
        directory: Path,
        label_scaler: Any,
        life_class_scaler: Any,
    ) -> None:
        self._save_weights(parameters, directory)
        joblib.dump(label_scaler, directory / "label_scaler")
        joblib.dump(life_class_scaler, directory / "life_class_scaler")

    @staticmethod
    def _round_loss(updates: list[ClientUpdate]) -> float:
        total = sum(update.samples for update in updates)
        if total <= 0:
            raise ValueError("A federated round produced no samples")
        return (
            math.fsum(float(update.metrics.get("loss", 0.0)) * update.samples for update in updates)
            / total
        )

    @staticmethod
    def _validation_mape(validation: Record) -> float:
        value = validation.get("mape")
        if isinstance(value, bool) or not isinstance(value, (int, float)):
            raise ValueError("Federated validation must produce a numerical mape")
        result = float(value)
        if not math.isfinite(result):
            raise ValueError("Federated validation mape must be finite")
        return result

    def _client_metrics(
        self,
        round_number: int,
        clients: list[_ClientData],
        updates: list[ClientUpdate],
        global_parameters: Parameters,
    ) -> Record:
        model = self.context.model
        records = []
        for item, update in zip(clients, updates, strict=True):
            evaluation = _Evaluation(
                self,
                model,
                item.loader.dataset,
                item.loader,
                stage="client",
                return_predictions=False,
            )
            records.append(
                {
                    "name": update.client,
                    "samples": update.samples,
                    "train": dict(update.metrics),
                    "evaluation": evaluation(global_parameters),
                }
            )
        return {"round": round_number, "clients": records}

    def _stamp_selection(self, path: Path) -> None:
        record = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(record, dict):
            raise ValueError("best_result.json must be an object")
        record["selection_rule"] = _SELECTION_RULE
        temporary = path.with_suffix(".json.tmp")
        temporary.write_text(
            json.dumps(record, ensure_ascii=False, allow_nan=False, indent=2), encoding="utf-8"
        )
        temporary.replace(path)

    def _write_clients(
        self,
        best_round: int | None,
        best_clients: Record | None,
        last_round: int,
        last_clients: Record | None,
    ) -> None:
        record = {
            "selection_rule": _SELECTION_RULE,
            "best_round": best_round,
            "last_round": last_round,
            "rounds": {
                "best": best_clients,
                "last": last_clients,
            },
        }
        target = Path(self.path) / _CLIENTS_FILE
        temporary = target.with_suffix(".json.tmp")
        temporary.write_text(
            json.dumps(record, ensure_ascii=False, allow_nan=False, indent=2), encoding="utf-8"
        )
        temporary.replace(target)

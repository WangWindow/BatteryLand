"""Supervised EOL regression with test labels withheld by the server."""

import json
import math
import sys
from collections.abc import Callable, Iterable, Iterator
from pathlib import Path
from typing import NamedTuple

import numpy as np
import torch
from torch import nn

from batteryland_compute.models.cycle import build_model
from batteryland_compute.models.extensions import create


def emit(kind: str, **values) -> None:
    print(
        json.dumps({"kind": kind, **values}, allow_nan=False),
        file=sys.__stdout__,
        flush=True,
    )


class Samples(NamedTuple):
    features: torch.Tensor
    labels: torch.Tensor
    indices: dict[str, torch.Tensor]


def _read(config: dict, cells: list[dict], device: torch.device) -> Samples:
    shape = (
        len(cells),
        config["early_cycles"],
        3,
        config["points_per_cycle"],
    )
    # One tensor per run. No original paths or Python objects in the inputs.
    features = np.fromfile("inputs.f32", dtype="<f4").reshape(shape)
    if not np.isfinite(features).all():
        raise ValueError("Non-finite input")
    return Samples(
        torch.from_numpy(features).to(device),
        torch.tensor(
            [c.get("eol", math.nan) for c in cells],
            dtype=torch.float32,
            device=device,
        ),
        {
            role: torch.tensor(
                [i for i, c in enumerate(cells) if c["role"] == role],
                dtype=torch.int64,
                device=device,
            )
            for role in ("train", "validation", "test")
        },
    )


class Scale(NamedTuple):
    mean: float
    scale: float


def fit_scale(labels: torch.Tensor) -> Scale:
    """Estimate only from the training partition, including singletons."""
    mean = labels.mean().item()
    std = labels.std(correction=0).item()
    return Scale(mean, std if std > 0 else 1.0)


def save_weights(path: str, model: nn.Module, scale: Scale) -> None:
    arrays = {
        k: t.detach().cpu().numpy() for k, t in model.state_dict().items()
    }
    np.savez(path, **arrays, **scale._asdict())


def load_weights(
    path: str, model: nn.Module, *, target: Scale | None = None
) -> Scale:
    with np.load(path, allow_pickle=False) as arrays:
        model.load_state_dict(
            {
                k: torch.from_numpy(arrays[k])
                for k in arrays.files
                if k not in Scale._fields
            },
            strict=True,
        )
        if target is not None:
            return target
        return Scale(float(arrays["mean"]), float(arrays["scale"]))


class Regression:
    def __init__(
        self,
        config: dict,
        samples: Samples,
        method: str = "scratch",
        *,
        scale: Scale | None = None,
        fit_target: bool = False,
    ):
        self.data = samples
        self.batch = config["batch_size"]
        self.components = config.get("components", {})
        self.model = build_model(config).to(samples.features.device)
        if scale is not None:
            self.scale = scale
        elif method == "scratch":
            self.scale = fit_scale(samples.labels[samples.indices["train"]])
        else:
            # Preserve the source units even for a single target cell.
            target = (
                fit_scale(samples.labels[samples.indices["train"]])
                if fit_target
                else None
            )
            self.scale = load_weights("source.npz", self.model, target=target)
        self.head_only = False
        self.config = config
        self.loss = None
        self.hook = None
        if method != "direct":
            self.loss = create(config, "loss")
            if isinstance(self.loss, nn.Module):
                self.loss.to(samples.features.device)
            self.hook = create(config, "hook")

    def freeze_features(self, freeze: bool) -> int:
        self.head_only = freeze
        if self.config.get("extensions", {}).get("model"):
            if freeze:
                raise ValueError("Custom models require full fine-tuning")
        else:
            self.model.cycles.requires_grad_(not freeze)
            self.model.sequence.requires_grad_(not freeze)
        return sum(
            p.numel() for p in self.model.parameters() if p.requires_grad
        )

    def configure(self, config: dict, epochs: int):
        """Use the model and local batch count to build the optimizer."""
        options = self.components
        adam = options.get("optimizer") == "adamBuilder"
        builder = torch.optim.Adam if adam else torch.optim.AdamW
        custom = create(config, "optimizers", model=self.model)
        if custom is not None:
            optimizer = (
                custom
                if isinstance(custom, torch.optim.Optimizer)
                else custom.build()
            )
            if not isinstance(optimizer, torch.optim.Optimizer):
                raise TypeError("Expected an optimizer")
        else:
            optimizer = builder(
                self.model.parameters(),
                lr=config["learning_rate"],
                weight_decay=options.get("weightDecay", 0 if adam else 0.01),
            )
        schedule = options.get("scheduler")
        scheduler = None
        batches = math.ceil(len(self.data.indices["train"]) / self.batch)
        custom_schedule = create(config, "schedulers")
        if custom_schedule is not None:
            scheduler = custom_schedule.build(optimizer, train_steps=batches)
            if not callable(getattr(scheduler, "step", None)):
                raise TypeError("Expected a scheduler")
        elif schedule:
            scheduler = torch.optim.lr_scheduler.OneCycleLR(
                optimizer,
                max_lr=schedule["maxLr"],
                pct_start=schedule["pctStart"],
                epochs=epochs,
                steps_per_epoch=batches,
            )
        return optimizer, scheduler

    def update(
        self,
        optimizer,
        scheduler=None,
        epoch: int = 1,
        correction: Callable[[torch.optim.Optimizer], None] | None = None,
    ) -> float:
        self.model.train()
        if self.head_only:
            # Do not randomize frozen features with dropout during adaptation.
            self.model.cycles.eval()
            self.model.sequence.eval()
        train = self.data.indices["train"]
        total = torch.zeros((), device=self.data.features.device)
        interval = self.components.get("batchLogInterval")
        criterion = (
            nn.functional.l1_loss
            if self.components.get("loss") == "mae"
            else nn.functional.mse_loss
        )
        batches = train[torch.randperm(len(train), device=train.device)].split(
            self.batch
        )
        for batch, ids in enumerate(batches, 1):
            optimizer.zero_grad(set_to_none=True)
            target = (
                self.data.labels[ids] - self.scale.mean
            ) / self.scale.scale
            prediction = self.model(self.data.features[ids])
            loss = (
                criterion(prediction, target)
                if self.loss is None
                else self.loss(prediction, target).mean()
            )
            loss.backward()
            if correction is not None:
                correction(optimizer)
            nn.utils.clip_grad_norm_(self.model.parameters(), 1.0)
            optimizer.step()
            if scheduler:
                scheduler.step()
            if interval and batch % interval == 0:
                emit(
                    "batch", epoch=epoch, batch=batch, loss=loss.detach().item()
                )
            if self.hook is not None:
                self.hook.run(
                    {"epoch": epoch, "config": self.config},
                    batch,
                    loss.detach(),
                )
            total += loss.detach() * len(ids)
        return float(total) / len(train)

    @torch.no_grad()
    def predict(self, ids: torch.Tensor) -> torch.Tensor:
        raw = torch.cat(
            [self.model(self.data.features[i]) for i in ids.split(self.batch)]
        )
        return raw * self.scale.scale + self.scale.mean

    def mae(self, role: str) -> float:
        self.model.eval()
        indices = self.data.indices[role]
        residuals = self.predict(indices) - self.data.labels[indices]
        return residuals.abs().mean().item()


def predictions(
    task: Regression, samples: int, cells: list[dict], role: str = "test"
) -> list[dict]:
    """Report deterministic estimates and optional MC dropout quantiles."""
    ids = task.data.indices[role]
    if not len(ids):
        return []
    task.model.eval()
    estimates = task.predict(ids).cpu()
    bounds = None
    if samples:
        # These two architectures have dropout and LayerNorm, no BatchNorm.
        task.model.train()
        draws = torch.stack([task.predict(ids) for _ in range(samples)])
        levels = draws.new_tensor([0.05, 0.95])
        bounds = draws.quantile(levels, dim=0).cpu()
        task.model.eval()

    return [
        {
            "id": cells[index]["id"],
            "estimate": estimates[i].item(),
            "lower": bounds[0, i].item() if bounds is not None else None,
            "upper": bounds[1, i].item() if bounds is not None else None,
        }
        for i, index in enumerate(ids.tolist())
    ]


class Scores(NamedTuple):
    loss: float
    training: float
    validation: float | None
    clients: tuple[dict, ...] = ()


def train(task: Regression, config: dict, method: str) -> Iterator[Scores]:
    optimizer, scheduler = task.configure(config, config["epochs"])
    for epoch in range(1, config["epochs"] + 1):
        freeze = method == "head" or (
            method == "staged" and epoch <= config["head_epochs"]
        )
        if epoch == 1 or freeze != task.head_only:
            trainable = task.freeze_features(freeze)
            if method in ("head", "staged", "full"):
                emit("phase", epoch=epoch, headOnly=freeze, trainable=trainable)
        loss = task.update(optimizer, scheduler, epoch)
        validation = (
            task.mae("validation")
            if len(task.data.indices["validation"])
            else None
        )
        yield Scores(loss, task.mae("train"), validation)


def select_checkpoint(task: Regression, scores: Iterable[Scores]) -> None:
    """Early stopping and checkpoint selection use validation samples only."""
    stop = task.components.get("earlyStop")
    delta = stop["delta"] if stop else 0
    best = math.inf
    selected = 0
    stale = 0
    for epoch, result in enumerate(scores, 1):
        value = result.validation
        extra = {}
        if stop and value is not None:
            if stop["monitor"] != "mae":
                with torch.no_grad():
                    task.model.eval()
                    ids = task.data.indices["validation"]
                    actual = task.data.labels[ids]
                    diff = task.predict(ids) - actual
                    if stop["monitor"] == "mape":
                        value = (diff.abs() / actual).mean().item() * 100
                    else:
                        value = diff.square().mean().sqrt().item()
            extra["monitor"] = value
        if value is not None and value < best - delta:
            best, selected, stale = value, epoch, 0
            save_weights("best.npz", task.model, task.scale)
        elif stop and value is not None and epoch > stop["leastEpoch"]:
            stale += 1
        emit("epoch", epoch=epoch, **result._asdict(), **extra)
        if stop and stale >= stop["patience"]:
            break
    save_weights("last.npz", task.model, task.scale)
    emit("evaluating", bestEpoch=selected)
    if selected:
        task.scale = load_weights("best.npz", task.model)


def run() -> None:
    context = json.loads(Path("context.json").read_text(encoding="utf-8"))
    config = context["config"]
    cells = context["cells"]
    torch.set_num_threads(2)
    trial = context.get("trial", {})
    evaluation = "weight_run_id" in config
    network = context["source"]["network"] if evaluation else config
    torch.manual_seed(trial.get("seed", network["seed"]))
    torch.use_deterministic_algorithms(True)
    method = "direct" if evaluation else trial.get("method", "scratch")
    device = torch.device("cuda:0")
    fit_target = bool((context.get("source") or {}).get("fitTarget"))
    if fit_target and method == "direct":
        raise ValueError("Unscaled weights require a target training partition")
    task = Regression(
        network, _read(config, cells, device), method, fit_target=fit_target
    )
    emit(
        "started",
        parameters=sum(p.numel() for p in task.model.parameters()),
        **task.scale._asdict(),
    )
    if method == "direct":
        emit("evaluating", bestEpoch=0)
    elif config.get("federated_strategy"):
        from batteryland_compute.training.federated import simulate

        select_checkpoint(task, simulate(task, config, cells))
    else:
        select_checkpoint(task, train(task, config, method))
    estimates = predictions(
        task,
        config.get("mc_samples", 0),
        cells,
        config.get("evaluation_role", "test"),
    )
    Path("predictions.json").write_text(
        json.dumps(estimates, allow_nan=False), encoding="utf-8"
    )

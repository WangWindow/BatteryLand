"""DeepPlatform task loaded only for a single-host Flower simulation."""

import json
from pathlib import Path

import numpy as np
import torch
from core.experiment.scalers import save_scalers
from core.register.registryhub import R
from flwr.app import (
    ArrayRecord,
    ConfigRecord,
    Context,
    Message,
    MetricRecord,
    RecordDict,
)
from flwr.clientapp import ClientApp
from flwr.common.constant import SUPERLINK_NODE_ID
from flwr.serverapp.strategy import (
    FedAdagrad,
    FedAdam,
    FedAvg,
    FedAvgM,
    FedProx,
    FedYogi,
)
from flwr.supercore.task_identity import TaskIdentity
from task.batteryLife_run import BatteryLifeRun
from torch.utils.data import DataLoader, Subset


def strategy_for(plan):
    count = plan["clients"]
    nodes = dict(
        min_train_nodes=count,
        min_available_nodes=count,
        fraction_train=1.0,
        fraction_evaluate=0.0,
        weighted_by_key="num-examples",
    )
    params = plan["params"]
    match plan["strategy"]:
        case "FedAvg":
            return FedAvg(**nodes)
        case "FedProx":
            return FedProx(proximal_mu=params["mu"], **nodes)
        case "FedOpt":
            optimizer = params["server_optimizer"]
            rate = params["server_lr"]
            if optimizer == "sgd":
                return FedAvgM(
                    server_learning_rate=rate,
                    server_momentum=params["server_beta1"],
                    **nodes,
                )
            step = dict(
                eta=rate, eta_l=plan["learning_rate"], tau=params["server_tau"]
            )
            if optimizer == "adagrad":
                return FedAdagrad(**nodes, **step)
            strategy = {"yogi": FedYogi, "adam": FedAdam}[optimizer]
            return strategy(
                beta_1=params["server_beta1"],
                beta_2=params["server_beta2"],
                **nodes,
                **step,
            )
        case _:
            raise ValueError("Unknown Flower strategy")


def weights(model):
    return ArrayRecord(torch_state_dict=model.state_dict())


class LocalGrid:
    """Deliver Flower messages serially on the assigned device."""

    def __init__(self, size, train):
        # Flower normally sets these in its simulation runner.
        TaskIdentity.run_id = 1
        TaskIdentity.task_id = 1
        TaskIdentity.node_id = SUPERLINK_NODE_ID
        self.contexts = {}
        for index in range(size):
            node = SUPERLINK_NODE_ID + index + 1
            self.contexts[node] = Context(
                run_id=1,
                node_id=node,
                node_config={"partition-id": index, "num-partitions": size},
                state=RecordDict(),
                run_config={},
            )
        self.app = ClientApp()
        self.app.train()(train)

    def get_node_ids(self):
        return list(self.contexts)

    def dispatch(self, messages):
        ordered = sorted(messages, key=lambda m: m.metadata.dst_node_id)
        if [m.metadata.dst_node_id for m in ordered] != self.get_node_ids():
            raise RuntimeError("Flower did not select the configured clients")
        replies = []
        for msg in ordered:
            node = msg.metadata.dst_node_id
            reply = self.app(msg, self.contexts[node])
            if reply.has_error() or reply.metadata.src_node_id != node:
                raise RuntimeError(f"Invalid Flower response from node {node}")
            replies.append(reply)
        return replies


@R.task.register
class BatteryLandFederation(BatteryLifeRun):
    """Reset the model to the global weights for each client update."""

    def load_data(self):
        factory = self.context.datafactory
        train, template = factory.get_dataset_loader("train")
        # Fit the shared target scale on training data alone.
        scalers = (
            train.return_label_scaler(),
            train.return_life_class_scaler(),
        )
        save_scalers(self.checkpoint_path, *scalers)
        count = self.context.federation["clients"]
        indices = [[] for _ in range(count)]
        for i, name in enumerate(train.total_filenames):
            indices[self.owner[name] - 1].append(i)
        if not all(indices):
            raise ValueError("每个联邦客户端至少需要一条可用训练样本。")
        # Keep incomplete batches, including small clients.
        settings = dict(
            batch_size=template.batch_size, collate_fn=template.collate_fn
        )
        self.loaders = [
            DataLoader(Subset(train, ids), shuffle=True, **settings)
            for ids in indices
        ]
        self.groups = {
            "train": (train, DataLoader(train, **settings)),
            "validation": factory.get_dataset_loader("val", *scalers),
            "test": factory.get_dataset_loader("test", *scalers),
        }

    def train_client(self, msg: Message, context: Context) -> Message:
        node = context.node_config["partition-id"]
        loader = self.loaders[node]
        local = self.context
        model = local.model
        round_id = msg.content["config"]["server-round"]
        torch.manual_seed(local.seed + round_id * len(self.loaders) + node)
        model.load_state_dict(msg.content["arrays"].to_torch_state_dict())
        optimizer = local.optimizer.build()
        if (
            getattr(local.scheduler, "pct_start", 0)
            * (local.epochs * len(loader))
            == 1
        ):
            raise ValueError(
                f"客户端 C{node + 1} 的学习率升温阶段只有一步。"
                "请调整 pct_start、批次大小或每轮本地训练次数。"
            )
        scheduler = local.scheduler.build(optimizer, len(loader))
        mu = msg.content["config"].get("proximal-mu", 0.0)
        reference = (
            [
                (p, p.detach().clone())
                for p in model.parameters()
                if p.requires_grad
            ]
            if mu
            else []
        )
        total = 0
        model.train()
        print(f"Round {round_id} · C{node + 1} · {len(loader.dataset)} samples")
        for epoch in range(local.epochs):
            self.hooks.emit("before_epoch", local, epoch)
            for i, batch in enumerate(loader):
                self.hooks.emit("before_iter", local, i, batch)
                curves, mask, labels, _, _, sample_weights, _, _ = batch
                optimizer.zero_grad()
                outputs = model(curves.to(local.device), mask.to(local.device))
                loss = (
                    local.loss(outputs, labels.to(local.device))
                    * sample_weights.to(local.device)
                ).mean()
                total += loss.detach() * len(labels)
                if reference:
                    loss = loss + 0.5 * mu * sum(
                        (p - start).square().sum() for p, start in reference
                    )
                local.accelerator.backward(loss)
                optimizer.step()
                scheduler.step()
                self.hooks.emit("after_iter", local, i, loss)
            self.hooks.emit("after_epoch_train", local, model)
        n = len(loader.dataset)
        metrics = MetricRecord(
            {"num-examples": n, "loss": float(total / (n * local.epochs))}
        )
        return Message(
            content=RecordDict({"arrays": weights(model), "metrics": metrics}),
            reply_to=msg,
        )

    def evaluate_round(self, epoch, reports, loss):
        """Score global weights on all samples and each client subset."""
        ctx = self.context
        record = {"epoch": epoch, "clients": reports}
        for group, (data, loader) in self.groups.items():
            metrics, predictions = ctx.validate.validate(
                ctx.accelerator,
                ctx.model,
                data,
                loader,
                return_predictions=True,
            )
            record[group] = metrics
            parts = [[] for _ in reports]
            for item in predictions:
                if item["target"] is not None:
                    parts[self.owner[item["file_name"]] - 1].append(item)
            for client, part in zip(reports, parts, strict=True):
                truth = np.array([row["target"] for row in part])
                predicted = np.array([row["prediction"] for row in part])
                client[group] = {
                    name: float(metric(truth, predicted)) if part else None
                    for name, metric in ctx.validate.used_metric_dict.items()
                }
                if group == "train":
                    client[group]["loss"] = client.pop("loss")
            if group == "test":
                test_predictions = predictions
        record["train"]["loss"] = loss
        with (Path(self.path) / "metrics.jsonl").open(
            "a", encoding="utf8"
        ) as stream:
            stream.write(
                json.dumps(record, allow_nan=False, ensure_ascii=False) + "\n"
            )
        print(
            f"Round {epoch} · training {record['train']} "
            f"· validation {record['validation']} · test {record['test']}"
        )
        return record, test_predictions

    def run(self):
        ctx = self.context
        plan = ctx.federation
        self.owner = json.loads(
            (Path(self.path) / "clients.json").read_text(encoding="utf8")
        )
        self.load_data()
        ctx.model.to(ctx.device)
        strategy = strategy_for(plan)
        grid = LocalGrid(plan["clients"], self.train_client)
        arrays = weights(ctx.model)
        self.hooks.emit("before_train", ctx)
        for epoch in range(1, plan["rounds"] + 1):
            messages = strategy.configure_train(
                epoch, arrays, ConfigRecord(), grid
            )
            replies = grid.dispatch(messages)
            arrays, metrics = strategy.aggregate_train(epoch, replies)
            if arrays is None or metrics is None:
                raise RuntimeError("Flower 未返回全局权重。")
            ctx.model.load_state_dict(arrays.to_torch_state_dict())
            clients = [
                {"client": i, "loss": r.content["metrics"]["loss"]}
                for i, r in enumerate(replies, 1)
            ]
            scores, predictions = self.evaluate_round(
                epoch, clients, metrics["loss"]
            )
            results = scores["train"], scores["validation"], scores["test"]
            ctx.early_stop.check(scores["validation"], epoch)
            final = ctx.early_stop.should_stop or epoch == plan["rounds"]
            if ctx.early_stop.is_best or (
                final and getattr(ctx, "save_stopping_checkpoint", False)
            ):
                self.save_checkpoint(
                    ctx.model, self.checkpoint_path, ctx.accelerator
                )
                self.save_best_result(
                    ctx.accelerator, epoch, *results, predictions
                )
            self.hooks.emit("epoch_over", ctx, *results)
            if ctx.early_stop.should_stop:
                break
        self.hooks.emit("after_train", ctx)

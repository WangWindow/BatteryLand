"""Single-process Flower simulation. No remote clients or privacy boundary."""

import random
from collections.abc import Iterable, Iterator
from contextlib import nullcontext

import torch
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
from flwr.supercore.task_identity import TaskIdentity

from batteryland_compute.training.eol import Regression, Samples, Scores, emit
from batteryland_compute.training.strategies import (
    ControlVariates,
    proximal,
    strategy_for,
)


def partition(data: Samples, cells: list[dict], node: int) -> Samples:
    """Use only the current client's train index for optimization."""
    ids = [i for i, c in enumerate(cells) if c["client"] == node]
    roles = {
        role: torch.tensor(
            [j for j, i in enumerate(ids) if cells[i]["role"] == role],
            dtype=torch.int64,
            device=data.features.device,
        )
        for role in ("train", "validation", "test")
    }
    if not len(roles["train"]):
        raise ValueError("A client needs training samples")
    index = torch.tensor(ids, device=data.features.device)
    return Samples(data.features[index], data.labels[index], roles)


def weights(task: Regression) -> ArrayRecord:
    """Serialize CUDA tensors to host memory for Flower messages."""
    return ArrayRecord({k: t.cpu() for k, t in task.model.state_dict().items()})


def client_app(
    config: dict, local: Regression, controls: ControlVariates | None
) -> ClientApp:
    app = ClientApp()

    @app.train()
    def train(msg: Message, context: Context) -> Message:
        epoch = msg.content["config"]["server-round"]
        torch.manual_seed(config["seed"] + epoch * 8 + context.node_id)
        local.model.load_state_dict(msg.content["arrays"].to_torch_state_dict())
        optimizer, scheduler = local.configure(config, config["local_epochs"])
        mu = msg.content["config"].get("proximal-mu", 0.0)
        update = (
            controls.round(context.node_id, local.model)
            if controls
            else nullcontext(proximal(local.model, mu))
        )
        with update as correction:
            for _ in range(config["local_epochs"]):
                loss = local.update(optimizer, scheduler, epoch, correction)
        metrics = MetricRecord(
            {
                "num-examples": len(local.data.indices["train"]),
                "loss": loss,
                "mae": local.mae("train"),
            }
        )
        return Message(
            content=RecordDict(
                {
                    "arrays": weights(local),
                    "metrics": metrics,
                }
            ),
            reply_to=msg,
        )

    @app.evaluate()
    def evaluate(msg: Message, context: Context) -> Message:
        local.model.load_state_dict(msg.content["arrays"].to_torch_state_dict())
        size = len(local.data.indices["validation"])
        metrics = MetricRecord(
            {"num-examples": size, "training": local.mae("train")}
        )
        if size:
            metrics["mae"] = local.mae("validation")
        # Stream bounded predictions only. Test labels stay in the service.
        test = local.data.indices["test"]
        if len(test):
            values = local.predict(test).tolist()
            for i in range(0, len(values), 96):
                emit(
                    "holdout",
                    epoch=msg.content["config"]["server-round"],
                    client=context.node_id - SUPERLINK_NODE_ID,
                    offset=i,
                    predictions=values[i : i + 96],
                )
        return Message(content=RecordDict({"metrics": metrics}), reply_to=msg)

    return app


class LocalClients:
    """Deliver Flower messages synchronously in a stable participant order."""

    def __init__(self, task: Regression, config: dict, cells: list[dict]):
        count = len(config["additional_splits"]) + 1
        self.controls = (
            ControlVariates()
            if config["federated_strategy"] == "SCAFFOLD"
            else None
        )
        self.apps = {}
        self.contexts = {}
        # Flower 1.46 initializes this process identity in its simulation
        # runner. BatteryLand owns one process per run, with no SuperLink.
        TaskIdentity.run_id = 1
        TaskIdentity.task_id = 1
        TaskIdentity.node_id = SUPERLINK_NODE_ID
        for client in range(1, count + 1):
            node = client + SUPERLINK_NODE_ID
            samples = partition(task.data, cells, client)
            # The global scale uses pooled training labels only.
            local = Regression(config, samples, scale=task.scale)
            self.apps[node] = client_app(config, local, self.controls)
            self.contexts[node] = Context(
                run_id=1,
                node_id=node,
                node_config={
                    "partition-id": client - 1,
                    "num-partitions": count,
                },
                state=RecordDict(),
                run_config={},
            )

    def get_node_ids(self) -> list[int]:
        return list(self.apps)

    def dispatch(self, requests: Iterable[Message]) -> list[Message]:
        messages = sorted(requests, key=lambda msg: msg.metadata.dst_node_id)
        if [
            msg.metadata.dst_node_id for msg in messages
        ] != self.get_node_ids():
            raise ValueError("Unexpected client selection")
        replies = []
        for msg in messages:
            node = msg.metadata.dst_node_id
            reply = self.apps[node](msg, self.contexts[node])
            if reply.has_error() or reply.metadata.src_node_id != node:
                raise ValueError("Invalid client response")
            replies.append(reply)
        return replies


def simulate(
    task: Regression, config: dict, cells: list[dict]
) -> Iterator[Scores]:
    """Let Flower perform sampling and weighted aggregation of all clients."""
    random.seed(config["seed"])
    pool = LocalClients(task, config, cells)
    count = len(pool.get_node_ids())
    strategy = strategy_for(config, count)
    arrays = weights(task)
    for epoch in range(1, config["epochs"] + 1):
        trained = pool.dispatch(
            strategy.configure_train(epoch, arrays, ConfigRecord(), pool)
        )
        arrays, metrics = strategy.aggregate_train(epoch, trained)
        if arrays is None or metrics is None:
            raise ValueError("No client updates")
        if pool.controls:
            pool.controls.aggregate()
        task.model.load_state_dict(arrays.to_torch_state_dict())
        evaluated = pool.dispatch(
            strategy.configure_evaluate(epoch, arrays, ConfigRecord(), pool)
        )
        # Each client reports post-aggregation training MAE. Only validation
        # samples contribute to checkpoint selection.
        scored = [
            msg for msg in evaluated if msg.content["metrics"]["num-examples"]
        ]
        validation = None
        if scored:
            assessment = strategy.aggregate_evaluate(epoch, scored)
            if assessment is None:
                raise ValueError("No client assessments")
            validation = assessment["mae"]
        clients = []
        for update, assessment_msg in zip(trained, evaluated, strict=True):
            before = update.content["metrics"]
            after = assessment_msg.content["metrics"]
            clients.append(
                {
                    "client": update.metadata.src_node_id - SUPERLINK_NODE_ID,
                    "loss": before["loss"],
                    "localMAE": before["mae"],
                    "training": after["training"],
                    "validation": after.get("mae"),
                    "test": None,
                }
            )
        yield Scores(
            metrics["loss"],
            task.mae("train"),
            validation,
            tuple(clients),
        )

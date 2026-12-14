import { stringify } from "yaml"
import { api } from "@/api/client"
import type { Split } from "@/api/types"

export const demoClients = ["客户端 A", "客户端 B"] as const
export const demoStages = [
  "检查数据与配置",
  "启动聚合服务",
  "提交联邦实验",
  "等待房间就绪",
  "加入客户端 A",
  "加入客户端 B",
]

function readyForDemo(split: Split) {
  return split.execution_ready && ["train", "val", "test"].every((part) => split.counts[part] > 0)
}

export async function demoSplits(signal: AbortSignal) {
  const items: Split[] = []
  for (let page = 1; ; page++) {
    const result = await api.splits({ page, page_size: 100 }, signal)
    items.push(...result.items)
    if (!result.items.length || items.length >= result.total) return items.filter(readyForDemo)
  }
}

/** The room has no data binding. Each join supplies its own immutable split version. */
function demoDocument(name: string, rounds: number) {
  return stringify({
    batteryland: {
      name,
      federated: {
        expected_clients: demoClients.length,
        rounds,
        local_epochs: 1,
        strategy: { name: "fedavg", parameters: {} },
      },
    },
    mate: { seed: 7, device: "auto", experiment: "federated-demo", epochs: 1 },
    task: { type: "BatteryLifeFederated" },
    runtime: { type: "accelerator", name: "accelerator", params: { device: "@device" } },
    datafactory: {
      type: "BatteryLifeDatasetFactory",
      params: {
        dataset: "client",
        root_path: "datasets/batteryLife",
        batch_size: 1,
        num_workers: 0,
        seq_len: 1,
        eval_cycle_min: 1,
        eval_cycle_max: 10,
        early_cycle_threshold: 10,
        charge_discharge_len: 30,
        weighted_loss: false,
      },
    },
    model: {
      type: "CPMLP",
      name: "model",
      params: {
        early_cycle_threshold: 10,
        charge_discharge_length: 30,
        d_model: 16,
        d_ff: 16,
        e_layers: 1,
        d_layers: 1,
        dropout: 0,
      },
    },
    optimizers: { type: "adamBuilder", name: "optimizer", params: { model: "@model", lr: 0.001 } },
    schedulers: {
      type: "oneCycleLRBuilder",
      name: "scheduler",
      params: { train_epochs: "@epochs", max_lr: 0.001 },
    },
    loss: { type: "mse" },
    metric: [{ type: "mape" }, { type: "rmse" }],
    validate: { type: "batteryLifeValidate", params: { used_metric: { mape: "@mape", rmse: "@rmse" } } },
  })
}

async function waitForRoom(id: string) {
  const deadline = Date.now() + 300_000
  while (Date.now() < deadline) {
    const data = await api.federatedRoom(id)
    if (data.join_allowed && !data.clients.length) return
    if (data.clients.length) throw new Error("已有客户端加入，请在实验详情中核对。")
    const status = await api.experimentStatus(id)
    if (
      ["failed", "cancelled", "stopped", "needs_reconciliation", "succeeded"].includes(status.state) ||
      (data.room && !["creating", "waiting"].includes(data.room.status))
    ) {
      throw new Error(data.room?.error || "房间已停止接收客户端，请查看实验日志。")
    }
    await new Promise((resolve) => setTimeout(resolve, 1500))
  }
  throw new Error("等待房间超过 5 分钟，请在实验详情中检查队列并手动加入客户端。")
}

/** Only poll reads. A failed write may already have reached the server. */
export async function startDemo(
  splits: [Split, Split],
  rounds: number,
  step: (index: number) => void,
  created: (id: string) => void,
) {
  if (splits[0].id === splits[1].id || !splits.every(readyForDemo)) {
    throw new Error("请选择两个不同且可训练的数据集划分。")
  }
  step(0)
  // The platform preview counts unique batteries without creating a merged split.
  const preview = await api.previewSplitMerge({
    sources: splits.map(({ id, version }) => ({ id, version })),
  })
  const members = preview.sources.reduce(
    (sum, { counts }) => sum + counts.train + counts.val + counts.test,
    0,
  )
  if (!preview.execution_ready) throw new Error("划分中有不可用的电池，请检查数据集。")
  if (members !== preview.counts.all) throw new Error("两个客户端的电池有重叠，请更换划分。")
  const name = `FedAvg 双客户端演示 · ${new Date().toLocaleString("zh-CN", { hour12: false })}`
  const config = demoDocument(name, rounds)
  const validation = await api.validateFederated(config)
  if (!validation.execution_supported) {
    throw new Error(validation.limitations.join("；") || "当前环境不支持联邦训练。")
  }
  step(1)
  const server = await api.startFederatedServer()
  if (server.status !== "running") throw new Error(server.error || "聚合服务尚未就绪。")
  step(2)
  const room = await api.createFederatedRoom({
    name,
    config_text: config,
    split_text: validation.split_text,
    receipt: validation.receipt,
  })
  created(room.id)
  step(3)
  await waitForRoom(room.id)
  for (const [index, split] of splits.entries()) {
    step(4 + index)
    await api.joinFederatedClient(room.id, {
      name: demoClients[index],
      split_id: split.id,
      split_version: split.version,
    })
  }
  return room.id
}

import { parse, stringify } from "yaml"
import { baseline, componentYaml } from "../../../contracts/compute/components/templates"
import type { Registration, UploadScope } from "../../../contracts/http/components"

export const samples: Record<UploadScope, string> = {
  model: `from torch import nn
from core.register.registryhub import R


@R.model.register("CycleMean")
class CycleMean(nn.Module):
    """按循环和采样点取均值，输出每块电池的标准化 EOL。"""

    def __init__(self, width: int = 24):
        super().__init__()
        self.layers = nn.Sequential(nn.Linear(3, width), nn.ReLU(), nn.Linear(width, 1))

    def forward(self, signals):
        # [批次, 循环, 电压/电流/容量, 采样点]
        return self.layers(signals.mean(dim=(1, 3)))
`,
  loss: `from core.register.registryhub import R


@R.loss.register("SquaredLoss")
class Squared:
    """自定义均方损失，直接在 CUDA 张量上计算。"""

    def __init__(self, factor: float = 1.0):
        self.factor = factor

    def __call__(self, y_pred, y_true):
        return self.factor * (y_pred - y_true).square().mean()
`,
  optimizers: `from torch.optim import SGD
from core.register.registryhub import R


@R.optimizers.register("SGDBuilder")
def build_sgd(model, lr: float, momentum: float = 0.9):
    """对所有参与训练的参数使用带动量的 SGD。"""
    return SGD(model.parameters(), lr=lr, momentum=momentum)
`,
  schedulers: `from torch.optim.lr_scheduler import StepLR
from core.register.registryhub import R


@R.schedulers.register("StepDecay")
class StepDecay:
    """每轮结束时衰减学习率。调度器在每个批次后调用。"""

    def __init__(self, gamma: float = 0.95):
        self.gamma = gamma

    def build(self, optimizer, train_steps):
        return StepLR(optimizer, step_size=train_steps, gamma=self.gamma)
`,
  hook: `from core.register.registryhub import R


@R.hook.register("FiniteLoss")
class FiniteLoss:
    """检测损失异常并停止当前任务。"""

    def run(self, context, batch, loss):
        if not loss.isfinite().all():
            raise ValueError(f"Non-finite loss at epoch {context['epoch']}, batch {batch}")
`,
}
const examples: Record<string, unknown> = {
  schedulers: { train_epochs: "@epochs", max_lr: "@lr", pct_start: 0.2 },
  hook: { interval: 10 },
  others: { enable: true, patience: 5, least_epoch: 1, monitor: "mae", which_is_better: "less" },
  metric: { k: 0.2 },
}

/** Derive built-in parameter examples from the same baseline as the editor. */
export function example(item: Registration) {
  const { scope, type } = item
  const part = { dataset: "数据集名称", id: "", versionId: "", split: 1 }
  const config = baseline(part, type === "CPTransformer" ? type : undefined)
  const template = parse(componentYaml(config, "示例", part))
  const defaults = template[scope]?.params ?? examples[scope] ?? {}
  const params = Object.fromEntries(
    item.parameters.flatMap((p) => {
      if (item.origin === "builtin" && Object.hasOwn(defaults, p.name)) return [[p.name, defaults[p.name]]]
      if (item.origin === "uploaded" && scope === "optimizers" && (p.name === "model" || p.name === "lr"))
        return [[p.name, `@${p.name}`]]
      return p.required ? [[p.name, null]] : []
    }),
  )
  const name = template[scope]?.name
  const component = { type, ...(name && { name }), ...(Object.keys(params).length && { params }) }
  return stringify({ [scope]: scope === "metric" ? [component] : component }, { lineWidth: 0 })
}

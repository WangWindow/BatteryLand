import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { makeZip } from "client-zip"
import { type DeploymentTarget, deployment, inferenceBundle, type ModelManifest } from "../../contracts/http/models"

type BundleManifest = ModelManifest & { targets: DeploymentTarget[] }

function requirements(target: DeploymentTarget) {
  return `requirements-${target}.txt`
}

function instructions(target: DeploymentTarget) {
  const device = target === "cuda" ? "cuda:0" : target
  const note = target === "cuda" ? "需要 NVIDIA 显卡和兼容的驱动。多卡时把 `cuda:0` 改为对应的可见设备编号。\n\n" : ""
  return `### ${deployment[target].label}

${note}\`\`\`sh
python -m pip install -r ${requirements(target)}
python infer.py --device ${device}
\`\`\``
}

function readme(info: BundleManifest) {
  const [primary] = info.targets
  if (!primary) throw new Error("模型清单缺少可用的推理设备。")
  const axes = info.shape.length === 5 ? "批次、循环、充放电阶段、通道、采样点" : "批次、循环、通道、采样点"
  const json = info.jsonInput
    ? `- \`python infer.py cell.json\` 读取 BatteryLife JSON 中的前 ${info.shape[1]} 条循环。请保留原始文件名，改名后用 \`--cell-name 原文件名.pkl\` 指定来源。`
    : "这份旧权重缺少训练时的输入标度，请提供已标准化的 .npy 特征。"
  return `# BatteryLand · ${info.model} · ${info.precision?.toUpperCase()}

${info.epoch == null ? "" : `第 ${info.epoch} 轮 · `}前 ${info.shape[1]} 圈单次预测 · 输出为寿命终点 EOL（圈）。

## 运行示例

在解压目录使用独立的 Python 3.12–3.14 环境。每个环境只安装一份依赖清单。
默认使用 ${deployment[primary].label}。用 \`--device\` 选择设备，初始化失败会终止推理。

${info.targets.map(instructions).join("\n\n")}

未指定输入文件时读取合成样例 \`example.npy\`，报告实际执行提供程序、预测值以及与 CPU 参考值的偏差。
加上 \`--benchmark\` 可测量推理耗时和进程峰值内存。

## 使用自己的数据

${json}
- \`python infer.py input.npy\` 读取形状为 ${info.shape.join(" × ")} 的 float32 数组，按${axes}排列。通道顺序为 ${info.channels?.join("、")}。预处理见 \`curves.py\`。
${info.targets.includes("cuda") ? "- 在命令后加 `--device cuda:0` 可使用第一块可见的 NVIDIA 显卡。\n" : ""}
模型已包含标签还原。输入和输出名称、版本、校验结果见 \`manifest.json\`。
`
}

/** Share the graph, preprocessing and example across all supported devices. */
export async function writeBundle(
  dir: string,
  exported: string,
  info: BundleManifest,
  computeDir: string,
  signal: AbortSignal,
): Promise<typeof inferenceBundle> {
  const entries: Record<string, Bun.BunFile | string> = {
    "manifest.json": Bun.file(join(dir, "manifest.json")),
    "model.onnx": Bun.file(join(dir, "model.onnx")),
    "infer.py": Bun.file(join(computeDir, "inference.py")),
    "curves.py": Bun.file(join(exported, "curves.py")),
    "example.npy": Bun.file(join(exported, "example.npy")),
    "README.md": readme(info),
  }
  for (const target of info.targets) {
    entries[requirements(target)] =
      `numpy==${info.versions.numpy}\n${deployment[target].runtime}==${info.versions.onnxruntime}\n`
  }
  const items = Object.entries(entries).map(([name, input]) => ({ name, input, lastModified: Date.now(), mode: 0o600 }))
  await writeFile(join(dir, inferenceBundle), makeZip(items, { compress: true }), { flag: "wx", mode: 0o600, signal })
  return inferenceBundle
}

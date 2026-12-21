import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { makeZip } from "client-zip"
import { type DeploymentTarget, deployment, type ModelManifest } from "../../contracts/http/models"

function readme(info: ModelManifest, target: DeploymentTarget) {
  const device = deployment[target].label
  const example = target === "cuda" ? " --device-id 0" : ""
  const axes = info.shape.length === 5 ? "批次、循环、充放电阶段、通道、采样点" : "批次、循环、通道、采样点"
  const json = info.jsonInput
    ? `- \`python infer.py cell.json${example}\` 读取 BatteryLife JSON 中的前 ${info.shape[1]} 条循环。请保留原始文件名，改名后用 \`--cell-name 原文件名.pkl\` 指定来源。`
    : "这份旧权重缺少训练时的输入标度，请提供已标准化的 .npy 特征。"
  return `# BatteryLand · ${info.model} · ${device}

${info.precision?.toUpperCase()} · 第 ${info.epoch} 轮 · 前 ${info.shape[1]} 圈单次预测 · 输出为寿命终点 EOL（圈）。

请使用独立的 Python 3.12–3.14 环境。${target === "cuda" ? "需要 NVIDIA 显卡及兼容的驱动。" : ""}
在解压目录运行以下命令。

\`\`\`sh
python -m pip install -r requirements.txt
python infer.py${example}
python infer.py${example} --benchmark
\`\`\`

默认读取合成样例 \`example.npy\`，报告实际执行提供程序、预测值以及与 CPU 参考值的偏差。
${target === "cuda" ? "多卡时调整 `--device-id`，CUDA 未就绪会终止推理。\n" : ""}
## 使用自己的数据

${json}
- \`python infer.py input.npy${example}\` 读取形状为 ${info.shape.join(" × ")} 的 float32 数组，按${axes}排列。通道顺序为 ${info.channels?.join("、")}。预处理见 \`curves.py\`。

模型已包含标签还原。输入和输出名称、版本、校验结果见 \`manifest.json\`。
`
}

/** Stream one archive at a time. Large model weights do not need a second in-memory copy. */
export async function writeBundle(
  dir: string,
  exported: string,
  info: ModelManifest,
  computeDir: string,
  target: DeploymentTarget,
  signal: AbortSignal,
) {
  const { file, runtime } = deployment[target]
  const entries: Record<string, Bun.BunFile | string> = {
    "manifest.json": JSON.stringify({ ...info, edge_device_type: target }, null, 2),
    "model.onnx": Bun.file(join(dir, "model.onnx")),
    "infer.py": Bun.file(join(computeDir, "inference.py")),
    "curves.py": Bun.file(join(exported, "curves.py")),
    "example.npy": Bun.file(join(exported, "example.npy")),
    "requirements.txt": `numpy==${info.versions.numpy}\n${runtime}==${info.versions.onnxruntime}\n`,
    "README.md": readme(info, target),
  }
  const items = Object.entries(entries).map(([name, input]) => ({ name, input, lastModified: Date.now(), mode: 0o600 }))
  await writeFile(join(dir, file), makeZip(items, { compress: true }), { flag: "wx", mode: 0o600, signal })
  return file
}

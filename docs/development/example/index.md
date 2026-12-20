# 调用示例

在运行 BatteryLand 的电脑上打开终端。以下命令只读取本机服务，不需要启动 Python 计算进程。先按启动窗口里的地址设置 `base`。示例使用 Bash 和 curl，最后一节需要开发环境里的 Bun。

## 核对运行版本

```bash
base=http://127.0.0.1:8000
curl -fsS "$base/health"
```

确认 `status` 为 `ok`，对照“设置 → 服务与存储”里的版本和构建标识。相同的 `version` 可能对应不同的 `buildId`。

## 估算一个文件夹还需处理多少文件

```bash
curl -fsS "$base/api/library"
```

在 `sources` 中按名称找到需要的来源。把下方的 `id` 替换成该来源的 `id`，将 `CALB` 换成实际文件夹名。`--data-urlencode` 可以处理带空格的名称。

```bash
id='替换为来源标识'
curl -fsSG "$base/api/sources/$id/inspection-plan" --data-urlencode 'group=CALB'
```

`count` 是范围内的文件数，`reviewed` 是已成功建立索引的文件数。两者相减可估算待处理的数量。若 `failed` 不为零，先核对这些文件的读取问题。这个请求不会改动购物车或开始索引。

## 按实验名称查看微调和对照

保持同一个终端，把 `name` 改成实际的迁移实验名。下面的命令先按名称查找实验，再用返回的 `runId` 获取本组现有结果。

```bash
name='CALB → Tongji · 全量微调'
BASE="$base" NAME="$name" bun - <<'JS'
const get = async path => {
  const response = await fetch(process.env.BASE + "/api/" + path)
  if (!response.ok) throw new Error(path + " HTTP " + response.status)
  return response.json()
}
const experiments = await get("experiments")
const matches = experiments.filter(item =>
  item.kind === "transfer" && item.name === process.env.NAME && !item.archived
)
if (matches.length !== 1) throw new Error("请核对实验名称和归档状态")
const experiment = matches[0]
if (!experiment.runId) throw new Error("该迁移实验还未提交")
console.log(experiment.name, "微调", experiment.runs, "对照", experiment.controls)
const series = await get("runs/" + experiment.runId + "/series")
console.table(series.map(({ trial, state }) => ({
  method: trial.method,
  cells: trial.trainCount,
  seed: trial.seed,
  state
})))
JS
```

只做一次全量微调时，可以看到一条 `full` 记录。用户追加对照后才有 `direct`（源模型直接预测）或 `scratch`（目标域从头训练）。直接预测没有目标训练样本。要区分主任务与可选对照的状态，见[迁移实验和按需对照](../api/index.md#迁移实验和按需对照)。

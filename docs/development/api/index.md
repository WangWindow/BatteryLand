# 接口参考

服务默认监听 `127.0.0.1:8000`。以下路径相对于启动时打印的地址。先用[只读示例](../example/index.md)核对实例和数据范围。接口字段以 `src/contracts/http/` 的类型和 JSON Schema 为准，路由入口在 `src/server/http.ts`。

## 连接本机服务

- `GET /health` 返回 `status`、`version` 和 `buildId`。同一版本的不同构建可以有不同的 `buildId`。
- `GET /api/library` 返回实例、数据源和运行平台。`windows` 表示服务主机是否为 Windows。`distribution` 的值为 `source` 或 `standalone`。
- 工作台从 `/api/library` **响应头**读取 `X-BatteryLand`，后续请求由 `src/client/api/http.ts` 携带该值。写请求需要此标头。JSON 请求使用 `Content-Type: application/json`。

绑定值用于判断是否仍连接原来的实例。收到 `409 instance_changed` 时，先保留未保存的内容并让用户核对当前服务，再重新获取实例和资源。不要自动重放写请求。

启用 [HTTPS 代理访问](../../usages/start/index.md#通过-https-反向代理访问) 后，本机和代理入口均需使用本次启动的 HTTP Basic 凭据。实例绑定和身份认证各自独立。收到 `401` 时核对凭据，收到 `403` 时检查域名、端口、来源和写请求标头。

## 从数据源到划分

| GET 路径 | 返回内容 |
| --- | --- |
| `/api/library/catalog`、`/api/library/cells` | 概览统计和按内容去重的电芯清单 |
| `/api/sources/:id/files` | 文件、标签、选择与索引状态 |
| `/api/sources/:id/selection`、`/api/sources/:id/selection/cart` | 选择摘要，以及按文件夹分组的已选文件、重复副本和冲突 |
| `/api/sources/:id/inspection-plan` | 指定范围的文件数、总大小、标签与索引统计 |
| `/api/inspections` | 当前进程最近的分析索引批次。尚未运行时为 `null` |
| `/api/datasets`、`/api/datasets/:id` | 版本列表、指定版本的成员与划分。`id` 是版本标识，`datasetId` 是所属数据集标识 |
| `/api/datasets/:id/attributes` | 指定版本的属性明细 |
| `/api/datasets/:id/splits/:split` | 规则、成员用途、排除原因和签名 |
| `/api/datasets/merge` | 可以合并的划分 |
| `/api/partitions` | 按当前实验用途汇总可用成员、跳过数和输入限制 |
| `/api/studies/options`、`/api/studies` | 独立域分析可选分组与已有记录 |

### 建立分析索引

先取 `inspection-plan`，再把相同范围、摘要键和处理方式提交给 `POST /api/sources/:id/inspections`。范围变化时服务端返回冲突，重新读取清单后再确认。并发由调度器分配。`workers` 是当前上限，`inFlight` 是正在处理的文件数，`peakWorkers` 是批内并发峰值，`reason` 说明暂缓派发的原因。

### 保存与修改划分

1. `POST /api/datasets/:id/partition` 预览分配规则和成员。`POST /api/datasets/:id/splits` 提交名称、`parameters` 和预览返回的 `signature`。
2. 更新已有划分使用 `PUT /api/datasets/:id/splits/:split`，另带原签名 `previous`。签名过期或成员已被引用时，先重新核对引用或复制划分。
3. `PATCH /api/datasets/:id` 和 `PATCH /api/datasets/:id/splits/:split` 携带新名称 `name` 和原名称 `previous`。数据集改名会影响同一数据集下的版本。
4. 从 JSON 新建和合并分别通过 `POST /api/datasets/import/preview`、`POST /api/datasets/merge/preview` 预览。核对来源和冲突后，使用对应的 `/import` 或 `/merge` 保存。

## 同步和登记组件

工作台从 DeepPlatform 读取组件清单。同步和解析源码使用数据读取环境的 Python 标准库。

| 请求 | 作用 |
| --- | --- |
| `GET /api/components` | 按注册域、名称、来源和状态列出组件与版本摘要 |
| `GET /api/components/:scope/:type` | 读取构造参数、源码和版本。`references` 列出未归档实验，`archivedReferences` 列出归档实验。用 `?digest=…` 查看历史版本 |
| `POST /api/components/sync` | 同步已安装的注册项。`count` 为同步数量，`missing` 列出需要核对声明的上传项 |
| `POST /api/components/inspect` | 传入 `filename` 和 `source`，只解析声明，供登记前预览 |
| `POST /api/components` | 登记文件中的注册项。更新时附当前 `key` 并保留原注册名和注册域 |
| `PUT /api/components/:scope/:type` | 传入当前 `key` 和目标 `state`，管理启用、停用或删除状态 |

## 校验、保存与提交实验

`GET /api/experiments` 按创建时间返回各实验的名称、修订、配置和执行状态。`taskType` 是 YAML 中 `task.type` 对应的 DeepPlatform 注册名，用于实验分组。缺少该字段的旧配置返回 `null`。`kind` 表示执行流程，同一流程可以对应多个任务。联邦模拟的 `kind` 为 `federated`，`taskType` 指客户端的本地任务。

`GET /api/experiments/references` 提供 YAML 里可用的 `key` 与 `label`。

| 请求 | 作用 |
| --- | --- |
| `POST /api/experiments/validate` | 用 `name`、`yaml` 校验组件、划分与输入。使用自定义组件时一并提供 `componentPins`。返回 `counts`、`skipped`、`short`、`runs` 等，不保存草稿或提交计算 |
| `POST /api/experiments` | 保存新草稿并返回实验和修订号 |
| `PUT /api/experiments/:id` | 更新未提交的草稿，带当前 `revision`。若其他页面已更新，先重新获取再处理差异 |
| `GET /api/experiments/:id/revisions`、`GET /api/experiments/:id/revisions/:revision` | 列出修订、读取指定修订 |
| `POST /api/experiments/:id/runs` | 提交已保存的修订。成功返回 `202` 和主任务记录，多项微调时返回首项 |
| `POST /api/experiments/:id/archive` | 提交 `revision` 与布尔值 `archived`，归档或还原实验 |

提交体包含 `revision`、`key` 和 `trusted`。`key` 由调用方为一次提交生成，例如 `crypto.randomUUID()`。用户确认输入文件和组件可信后才可传 `trusted: true`。网络中断后，用相同实验、修订和键重试可以取回原记录。若要重复一份已经提交的配置，请创建新草稿。

**评估只读取一个组。** 查询 `GET /api/partitions` 时传 `role=validation` 或 `role=test`，再带 `weights`（训练任务标识），以及模型要求的 `cutoff`。按所选组读取 `counts`、`skipped`、`unlabelled` 和 `overlap`。保存时还要核对 YAML 对应的模型引用与输入形状。

## 迁移实验和按需对照

1. `GET /api/transfer/sources` 列出兼容的基线权重。`GET /api/partitions/:split/sample?size=32&seed=42&repeats=3&cutoff=100` 返回取样并集。`training` 统计各个种子取样后的不同电芯数，可能大于单次取样的 32。
2. 通过实验提交接口只提交微调。`GET /api/runs/:id/series` 列出同一实验内的微调和已有对照。实验汇总的 `runs`、`running` 对应主任务，`controls`、`controlsRunning` 对应追加的对照。
3. 当所有主任务都已结束，从一项成功的微调记录调用 `POST /api/runs/:id/controls`。路径使用**微调任务的标识**。归档的实验需要先还原。
4. `method` 为 `direct` 时，在同一测试组直接评估源权重。`scratch` 对应同一样本量、同一种子的从头训练。两者都要求用户确认 `trusted`。普通重复请求复用已有记录。仅在明确重试已取消、中断或失败的对照时，另外传 `retryOf`，值为那项对照的任务标识。

在迁移实验内，`GET /api/transfer/:source/domains/:split` 读取域分布。`POST /api/transfer/analyses` 提交信号与模型特征计算，`GET /api/transfer/analyses/:id` 读取状态。它们和独立“域分析”的 `/api/studies` 记录用途不同。

## 进度、结果和日志

| GET 路径 | 返回内容 |
| --- | --- |
| `/api/runs?experiment=…` | 实验的任务记录。`page` 从 1 开始，`search` 搜索名称或模型 |
| `/api/runs/:id`、`/api/runs/:id/report` | 任务详情、报告与产物清单。报告适合读取预测，无需拉取事件历史 |
| `/api/runs/:id/log?cursor=0` | `train.log` 增量，按字节游标续读 |
| `/api/runs/:id/events`、`/api/runs/:id/events/download` | 单项任务事件，支持 `q` 检索和 `before` 翻页。下载为 JSONL |
| `/api/runs/:id/artifacts/:name`、`/api/runs/:id/archive` | 指定文件、当前任务的归档 ZIP。文件名含子目录时对整个相对路径做 URL 编码 |
| `/api/logs`、`/api/logs/history` | 最近 200 条系统日志、历史记录与写入失败统计。`memoryOnly` 表示仅保存在内存 |
| `/api/logs/events?experiment=…` | 按实验标识查运行事件。`run` 参数使用数字编号。最多返回最近 5,000 条匹配事件 |
| `/api/activity`、`/api/activity/status` | 存储、内存、设备、队列与最近的计算状态 |
| `/api/weights`、`/api/models` | 可用训练权重与 ONNX 模型列表 |
| `POST /api/runs/:id/export`、`POST /api/weights/:id/export` | 从实验检查点或导入的权重导出 ONNX，返回导出记录和任务状态 |
| `/api/models/:id/files/:file` | 可用的 ONNX 文件、清单或导出的推理包 |

`POST /api/runs/:id/cancel` 停止一项任务，`POST /api/runs/:id/series/cancel` 停止同组未完成的任务。已完成的结果保留。只想比较结果时，使用已有报告和 `/api/runs` 的 `compareTo`、`compatibleWith` 查询参数，无需提交任务。

### 从检查点导出

实验权重使用 `POST /api/runs/:id/export`，导入的权重使用 `POST /api/weights/:id/export`。两个入口使用相同的请求体。

```json
{
  "checkpoint": "checkpoint",
  "precision": "fp32",
  "edge_device_type": "cuda"
}
```

可选的 `edge_device_type` 只校验目标设备是否受支持。每种精度生成一份 `onnx-export.zip`，包含 `manifest.json` 中 `targets` 对应的依赖清单。FP32、FP16 支持 CPU 和 CUDA，动态 INT8 仅支持 CPU。旧记录保留原文件名。导出上传的模型前，先核对并确认信任存档源码，再传入对应的 `trusted_model_sha256`。在 `GET /api/models` 中按导出记录的 `id` 查询状态，`ready` 后按 `files` 列表下载。使用方法见[推理包](../../usages/models/export/index.md)。

## 删除前检查引用

先在下表的资源路径后加 `/usage` 发起 `GET`。`effects` 说明删除范围，`blocked` 列出必须先处理的引用，`archived` 列出只需提示的归档实验。用户确认后，向**资源路径本身**发送 `DELETE`，JSON 请求体只携带此次预览返回的 `key`。若收到冲突，重新预览并确认范围。

| 资源路径 | 删除范围 |
| --- | --- |
| `/api/datasets/:version/splits/:split` | 指定划分 |
| `/api/datasets/:version` | 一个版本及其划分 |
| `/api/datasets/groups/:datasetId` | 整个数据集及其版本和划分 |
| `/api/weights/:id` | 模型库中单独导入的权重及配套文件 |
| `/api/models/:id` | ONNX 模型及部署包 |
| `/api/experiments/:id` | 实验的修订、结果和产物。响应中的 `cleaned` 表示文件是否已清理完毕 |

这里的 `key` 由服务端根据引用和删除范围生成。它与调用方为提交实验生成的 `key` 用途不同。

归档实验仍可读取原始报告。`GET /api/experiments` 中的 `removedInput` 记录已移除的模型或源实验名称，`removedSplits` 列出仅剩快照的划分 ID。还原实验不会恢复这些资源。

## 环境操作

`GET /api/environments` 返回环境、功能关联和最近一次操作。创建与软件包变更返回 `202`，后续查询 `operation` 查看结果。请求结构见 `src/contracts/http/environments.ts`。

| 请求 | 操作 |
| --- | --- |
| `GET /api/devices`、`GET /api/compute`、`GET /api/training` | 可见显卡、读取环境与训练环境状态 |
| `POST /api/compute/prepare`、`POST /api/training/prepare` | 检查已关联的环境，不会安装依赖。训练环境还要检查显卡和 CUDA |
| `GET /api/environments/discover`、`GET /api/environments/:id/packages` | 查找可登记解释器、列出已安装软件包 |
| `POST /api/environments`、`POST /api/environments/register` | 创建新环境、登记可信的已有解释器 |
| `PUT /api/environments/selection` | 为 `reader` 或 `training` 指定环境，`id` 为 `null` 时解除关联 |
| `PATCH /api/environments/:id` | 更改显示名称 |
| `POST /api/environments/:id/packages` | 安装推荐依赖、安装、更新或卸载指定包 |
| `GET /api/environments/operations/:id/log?cursor=0` | 环境操作输出，按字节游标续读。`active` 表示仍在执行 |
| `DELETE /api/environments/operations/:id` | 请求取消正在执行的操作 |
| `DELETE /api/environments/:id` | 取消外部环境登记。仅对 `canDeleteFiles` 为真的环境使用 `?files=true` 删除目录 |

## 文件预览与文档

预览文本时，在文件请求中加入 `?preview=1`。响应最多包含前 4 MiB，`X-Preview-Truncated` 为 `1` 表示内容已截断。下载或打开模型时读取完整文件。

`GET /api/tools/netron` 查询可选查看器。`POST` 下载指定版本，`PUT` 接收完整 wheel 文件，`DELETE` 卸载查看器。服务端校验文件长度和 SHA-256，只加载包内前端资源。工作台通过 `MessageChannel` 把模型传给隔离的预览框。适配代码在 `src/server/netron/`。

`GET /api/guide/pages` 按章节顺序列出文档，`?text=1` 会包含检索正文。`GET /api/guide/article?id=…` 返回单页语法树。`GET /api/guide/manual.zip` 下载离线手册和图片，`GET /api/guide/README.md` 只读取合并后的 Markdown。

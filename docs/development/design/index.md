# 架构与数据流

React 工作台通过 HTTP 调用本机的 Bun 服务。服务负责登记数据、检查实验输入、调度计算，并把索引和运行记录保存在 SQLite 中。查看已有划分、编写配置和查阅手册都能独立于 Python 工作。

读取电芯和执行分析时，服务调用 `src/compute`。训练、评估和微调由 [DeepPlatform 的实验入口](../compute/index.md)执行。联邦模拟复用该入口，由工作台的 Python 模块对接 Flower。每次运行都有独立的输入、日志和结果文件。

| 位置 | 主要职责 | 阅读起点 |
| --- | --- | --- |
| `src/client/` | React 工作台、图表、Monaco 和文档 | `workbench/Workbench.tsx` |
| `src/contracts/http/` | 请求参数、返回类型和 JSON Schema | `data.ts`、`datasets.ts`、`experiments.ts` |
| `src/server/` | Bun 服务、Hono 路由、调度和持久数据 | `main.ts`、`http.ts` |
| `src/contracts/compute/` | 信号、计算输入和结果约定 | 按任务查找对应类型 |
| `src/compute/` | 电芯解析、信号处理和域分析 | `__main__.py` |
| `src/deeplatform/` | 训练、评估、微调和模型导出 | `main.py` |
| `src/docs/` | 文档目录、正文编译及离线手册 | `library.ts` |

## 从浏览电芯到获取信号

打开文件目录时，工作台只请求清单。点击曲线才需要读取电芯。跟踪一次请求时，可以从 `src/client/features/data/` 的预览操作出发，经 `src/client/api/http.ts` 找到服务端的 `src/server/data/routes.ts`。

![按内容摘要查询信号缓存，命中则返回曲线，未命中则先用 Python 生成缓存](./signal-cache.svg "同一份电芯内容可以复用曲线缓存。选定循环后，再读取该段信号。")

1. `src/server/data/signals.ts` 核对文件，按内容摘要查找信号缓存。相同电芯同时收到的预览请求可以共用一次读取。
2. 缓存缺失时，`src/compute` 解析 PKL，生成逐圈概要和信号数据。`src/server/storage/cache.ts` 管理这些文件。
3. 工作台拿到逐圈概要就可以画出容量曲线。选定某一圈时，只请求对应的信号片段。

分析索引和信号缓存的用途不同。前者供概览、质量核验和划分复用，后者加速曲线查看。排查概览中缺少电芯的问题时，可以先看 `src/server/data/files.ts` 选择的索引范围，再检查相应的分析记录。

## 从划分到执行

以“用 CALB 权重微调 Tongji，再决定是否从头训练”为例。工作台负责选定和记录输入，DeepPlatform 负责一次具体的模型计算。

| 步骤 | 主要代码 | 交接内容 |
| --- | --- | --- |
| 选择资源 | `src/server/experiments/references.ts`、`src/contracts/compute/references.ts` | 用名称呈现资源，按字段转换回稳定引用 |
| 编辑和校验 | `src/client/features/experiments/`、`src/server/experiments/drafts.ts` | 读取 YAML、核对组件版本与权重、返回可用数量和跳过原因 |
| 确定电芯 | `src/server/experiments/plan.ts` | 以划分为起点，应用观察窗口和取样规则，核对源域与目标域是否独立 |
| 提交 | `src/server/runs/records.ts` | 一次提交在事务中登记主任务。迁移实验此时仅登记微调 |
| 派发 | `src/server/runs/queue.ts`、`scheduler.ts` | 根据并发限制和可用设备选择任务，启动计算进程 |
| 计算与归档 | `src/server/runs/platform.ts`、`src/deeplatform/` | 准备具体配置与分组文件，读取指标，核对实际预测与预期电芯 |
| 展示 | `src/client/features/runs/ExperimentResults.tsx` | 根据任务类型和产物显示进度、预测、配置、日志或对照 |

校验不会预留 GPU，也不会锁住外部文件。保存和提交之间环境、组件、数据都可能变化，因此服务端在提交与输入准备时还会核对依赖。详细字段见[实验提交接口](../api/index.md#校验保存与提交实验)。

### 为什么对照单独提交

要判断预训练是否有帮助，用户可以在微调成功后追加目标域从头训练。工作台复用微调的训练成员与种子，去掉预训练权重。源模型直接预测只使用相同的目标测试组，同一个实验可复用一次。两种对照都不创建新的顶层实验。

“对比其他实验”只读取已有结果。新增比较视图时，遵循这个边界，避免在加载页面或切换图表时触发计算。

## 持久化与升级

数据库定义和升级步骤在 `src/server/storage/migrations/`。`034_experiment_submissions.sql` 与 `src/server/storage/submissions.ts` 处理历史上重复提交的实验，保留运行标识、原始 YAML 和已有产物路径。`035_named_partitions.sql` 支持按名称管理划分。

`039_experiment_task.sql` 保存任务类型和组件引用索引。归档状态由实验记录统一维护，查询组件和删除依赖时再区分活动引用与归档引用。`040_archived_inputs.sql` 将划分的修改限制与历史保留分开。只剩历史引用时可以修改划分，旧成员快照留给原实验查看结果和核对数据重叠。

升级前[备份用户库](../../usages/settings/index.md)。给已有库增加字段或调整约束时追加迁移，保留已交付的迁移文件。涉及划分引用时，同时核对 `src/server/data/removal.ts` 的阻止条件和历史快照保留条件。

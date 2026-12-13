# 部署与配置

本文是 BatteryLand 的部署与配置参考：安装细节、数据位置、`.env` 的每一项、启动选项、日志和资源
限制。第一次运行只需要 [README](../README.md) 里的快速开始。

## 环境要求

- Linux
- Python 3.14 或更高版本、[uv](https://docs.astral.sh/uv/)
- [Bun](https://bun.sh/) 1.4 或更高版本
- 实际运行 GPU 训练或导出模型时，需要 NVIDIA GPU 和兼容驱动

## 安装

克隆时带上 DeepPlatform 子模块：

```bash
git clone --recurse-submodules https://github.com/WangWindow/BatteryLand.git
cd BatteryLand
```

后端和开发依赖：

```bash
uv python install 3.14
uv sync --python 3.14
```

前端依赖：先确认 `bun --version` 为 1.4 或更高，旧版无法读取当前锁文件。

```bash
cd src/batteryland_ui
bun install --frozen-lockfile
cd ../..
```

训练与 ONNX 导出使用独立的训练环境（包含 PyTorch，下载时间较长）：

```bash
UV_PROJECT_ENVIRONMENT=.venv-training uv sync --python 3.14 \
  --only-group training --only-group deploy
```

## 数据位置

数据文件不随仓库克隆。BatteryLife 数据默认从 `/data/BatteryLife_Processed` 读取；若实际目录不同，
在 `.env` 中修改：

```dotenv
BATTERYLAND_DATASET_ROOTS=/绝对路径/数据目录
```

多个目录用英文逗号分隔，别名取每个文件夹名。需要显式别名时使用高级形式：

```dotenv
BATTERYLAND_SOURCE_ROOTS={"battery_life":"/绝对路径/数据目录"}
```

平台原有的电池目录会在启动后自动扫描数据文件；这项扫描只读取文件清单，不解析电池内容。未配置
BatteryLife 数据时，平台的其他功能仍可启动。

电池详情、数据概览和多曲线对比使用平台的分析服务按需读取数据。首次打开某块电池通常几秒内
完成；仍未就绪时页面会轮询。在“数据概览”点击“建立分析索引”会创建持久化的后台任务，可暂停、
继续或取消，服务重启后保留为暂停状态；相同内容的副本只分析一次，原始数据目录只读。计算口径、
接口与存储见[电池分析服务](integrations/battery-analysis.md)。

### 数据集描述文件（可选）

新增数据集只需把数据文件夹放到服务器上，并让 `BATTERYLAND_DATASET_ROOTS`（或
`BATTERYLAND_SOURCE_ROOTS`）指向它；平台在下次目录扫描时自动发现，不需要改代码或在数据库中登记。
每个根目录的顶层可以放一个可选的 `batteryland.datasets.json`，用来描述寿命标签目录、seen/unseen
标签目录和内置切分清单目录；没有这个文件时行为与以前完全一致。文件格式、字段和问题检查见
[电池分析服务](integrations/battery-analysis.md#数据集描述文件可选)，示例见
[`batteryland.datasets.json`](examples/batteryland.datasets.json)。

## 部署配置（.env）

所有位置和限制都来自项目根目录的 `.env`。首次运行 `./scripts/run.sh` 时会自动从
`.env.example` 创建 `.env`；也可以手动执行：

```bash
cp .env.example .env
# 编辑 BATTERYLAND_DATASET_ROOTS 指向本机数据目录
./scripts/run.sh
```

优先级为：真实环境变量 > `.env` > 内置默认值。`.env` 只支持每行一个 `KEY=VALUE`，
`#` 开头的行为注释，值可以用单引号或双引号包围；不做变量展开，也不会被当作 shell 代码执行。
启动脚本每次启动前都会打印实际使用的位置；配置有问题时会停下并指出要修改的行。

使用 `--doctor` 检查机器而不启动服务（每一项同时标出来自环境变量、`.env` 还是默认值）：

```bash
./scripts/run.sh --doctor
# 或
.venv/bin/python -m batteryland.app.main doctor
```

| 设置 | 环境变量 | 默认值 |
| --- | --- | --- |
| 数据目录 | `BATTERYLAND_DATA_DIR` | `var` |
| 数据集位置（逗号分隔；别名取文件夹名，默认目录的别名固定为 `battery_life`） | `BATTERYLAND_DATASET_ROOTS` | `/data/BatteryLife_Processed` |
| 数据集别名映射（高级，JSON） | `BATTERYLAND_SOURCE_ROOTS` | 未设置 |
| 训练 provider 插件 | `BATTERYLAND_PROVIDER` | `deeplatform` |
| DeepPlatform 检出目录 | `BATTERYLAND_PROVIDER_ROOT` | `src/deeplatform` |
| 训练环境解释器 | `BATTERYLAND_TRAINING_PYTHON` | `.venv-training/bin/python` |
| 联邦服务端监听地址（平台启动的进程） | `BATTERYLAND_FEDERATED_SERVER_HOST` | `127.0.0.1` |
| 联邦服务端端口（平台启动的进程） | `BATTERYLAND_FEDERATED_SERVER_PORT` | `8317` |
| BatteryLife 源码根目录（可选） | `BATTERYLAND_BATTERYLIFE_ROOT` | 未设置 |
| API 和 UI 监听地址 | `BATTERYLAND_BACKEND_HOST` | `0.0.0.0`（无身份验证） |
| API 和 UI 端口 | `BATTERYLAND_BACKEND_PORT` | `8000` |
| 构建好的 UI 目录 | `BATTERYLAND_UI_DIST` | `src/batteryland_ui/dist` |
| Vite 开发地址（仅 `--dev`） | `BATTERYLAND_UI_HOST` | `0.0.0.0` |
| Vite 开发端口（仅 `--dev`） | `BATTERYLAND_UI_PORT` | `5173` |
| 分析并发进程数 | `BATTERYLAND_ANALYSIS_WORKERS` | `4`（1–16） |
| 每块 GPU 并发训练数 | `BATTERYLAND_MAX_JOBS_PER_GPU` | `1` |
| 训练任务最小空闲显存（字节） | `BATTERYLAND_MIN_FREE_GPU_BYTES` | `2147483648` |
| 分析等待时间（秒） | `BATTERYLAND_ANALYSIS_WAIT_SECONDS` | `20` |
| 分析硬超时（秒） | `BATTERYLAND_ANALYSIS_TIMEOUT_SECONDS` | `900` |
| 单个分析进程内存上限（字节） | `BATTERYLAND_ANALYSIS_MEMORY_LIMIT_BYTES` | `8589934592` |
| 组件上传上限（字节） | `BATTERYLAND_COMPONENT_LIMIT` | `1048576` |
| 检查点上限（字节） | `BATTERYLAND_CHECKPOINT_LIMIT` | `1073741824` |
| 导出缓存保留时间（秒，0 表示不按时间清理） | `BATTERYLAND_EXPORT_TTL_SECONDS` | `604800`（7 天） |
| 导出缓存总量预算（字节，0 表示不按总量清理） | `BATTERYLAND_EXPORT_MAX_BYTES` | `2147483648`（2 GiB） |
| 目录扫描间隔（秒） | `BATTERYLAND_CATALOG_SCAN_INTERVAL_SECONDS` | `120`（≥15） |
| 启动时自动扫描目录 | `BATTERYLAND_AUTO_INDEX_CATALOG` | `1` |
| 日志级别 | `BATTERYLAND_LOG_LEVEL` | `INFO` |
| 日志目录 | `BATTERYLAND_LOG_DIR` | `<数据目录>/logs` |
| 滚动日志保留份数 | `BATTERYLAND_LOG_BACKUPS` | `5`（0–50） |
| 校验回执签名密钥 | `BATTERYLAND_VALIDATION_SECRET` | 空；启动脚本会在数据目录生成 |
| 使用其他 `.env` 文件 | `BATTERYLAND_ENV_FILE` | 项目根目录 `.env` |

任何变量的值无效时，启动会失败并指出变量名以及期望的类型或范围，不会再静默回退。

## 启动

在项目根目录运行：

```bash
./scripts/run.sh
```

默认是生产模式：首次启动会在需要时构建前端，然后只启动一个后端进程，由它直接提供构建好的
UI 和 API。界面地址是 <http://localhost:8000/>（或配置的
`BATTERYLAND_BACKEND_HOST`:`BATTERYLAND_BACKEND_PORT`）；从其他电脑访问服务器时，将
`localhost` 换成服务器地址。后端 API 文档位于同一个地址下的 `/docs`。按 `Ctrl+C` 停止服务。

默认监听 `0.0.0.0`，目前还没有身份验证，局域网内可以访问界面和 API。只允许本机访问时，把
`BATTERYLAND_BACKEND_HOST` 改成 `127.0.0.1`，再通过 SSH 隧道转发端口。

开发时使用 Vite 开发服务器（地址为 `BATTERYLAND_UI_HOST:BATTERYLAND_UI_PORT`，默认
<http://localhost:5173>）：

```bash
./scripts/run.sh --dev
```

`--no-build` 跳过自动构建，`--rebuild` 强制重新构建；只启动后端可运行
`./scripts/run.sh --services-only`，已有构建时它也会提供 UI。

如果默认端口已被占用，脚本会在启动前说明是哪个进程占用的，并给出处理方式；加 `--auto-port`
会自动改用空闲端口。同时运行第二个实例时，还要用 `BATTERYLAND_DATA_DIR` 指定另一个数据目录，
因为一个数据目录同一时间只由一个后端管理。全部选项见 `./scripts/run.sh --help`。

## 运行文件与日志

数据库、运行状态、日志和实验产物默认保存在项目的 `var/` 目录。布局如下：

```text
var/
  platform.sqlite                 # 实验、划分、队列、操作日志
  .validation-secret             # 校验回执签名密钥
  .service-token / .backend.lock # 本地服务身份和单实例锁
  backups/                       # 迁移前的数据库快照
  scheduler/node-id              # 本机调度节点标识
  logs/backend.log               # 后端日志（滚动）
  cache/fingerprints.json        # 数据文件指纹缓存
  workspaces/<fingerprint>/      # 共享只读数据工作区（新实验）
      .batteryland-workspace.json
      data/<电池文件>.pkl -> 源文件
      Life labels/*.json
      seen_unseen_labels/*.json
  experiments/<实验 id>/
      inputs/                    # 可恢复的执行输入和回执
      runs/<时间戳>_<随机串>/     # 训练进程输出（新目录不重复实验 id）
      workspace/                 # 旧实验自有的工作区，保留可读
  checkpoints/<bundle-id>/       # 稳定的权重和 scaler 包
  uploads/<uuid>/<文件名>        # 上传后、登记前的暂存文件
  exports/                       # 模型导出下载缓存，按时间和总量清理
  domain-shift/features/         # 域差异的周期特征缓存
  domain-shift/model-features/   # 模型特征帧缓存
  federated-server/              # 平台托管的联邦服务端产物（房间、逐轮模型、结果）
  analysis/tasks/                # 电池分析 worker 的临时请求/结果文件
  training/plugins/<provider 修订>/ # 训练运行时；只保留活动、被引用和上一版
  training/cache/{matplotlib,huggingface,wandb,xq}/ # 训练进程缓存
  bundles/                       # 预留目录；当前功能不使用
```

这些位置只在 `src/batteryland/storage/roots.py` 的登记表里定义一次。本车道触及的模块——报告的根目录
列表、清理策略、`doctor`、数据库备份、导出、检查点、共享/实验工作区、日志和上传——都通过
`StorageRoots` 的辅助函数取路径，不再各自拼接目录名。数据集、分析等并行车道拥有的模块仍
暂时保留原有拼接，迁移由对应车道完成。设置项的含义不变：例如 `BATTERYLAND_LOG_DIR` 仍可覆盖
日志目录，`BATTERYLAND_DATA_DIR` 仍是所有位置的根。

`inputs/` 中的每个文件都有读取方，不要手工删除：`config.yaml`、`split.json`、`manifest.json`
是恢复执行和校验回执的依据；`start-intent.json` 与 `.start.lock` 保证同一实验只启动一次；
`prepare-receipt.json`、`process-receipt.json` 是进程回执，`provider-input.yaml` 是实际交给
provider 的配置证据，`pretrain/` 只在需要检查点的任务中出现。

新实验的 `runs/` 目录名采用 `<时间戳>_<随机串>`，同时按名称可排序；旧实验的
`<实验 id>_<时间戳>_...` 目录继续通过回执里的 `directory_ref` 读取，不需要改名。共享工作区按
“同一切分版本 + 同一组数据根目录 + 同一份标签内容”复用；创建时加锁并原子发布，之后只读。
修改源标签目录或切分版本会得到新的工作区，不会改动旧实验。当前版本不自动删除没有被引用的
共享工作区（旧回执没有记录对应指纹，删除无法证明安全）；确认没有实验使用后，可以按目录名手工
删除 `var/workspaces/` 下的条目。

### 联邦服务端

联邦实验使用的服务端由平台从同一份代码启动，不单独部署另一个项目。它不连数据库、不申请
GPU，房间只保存在进程内存里；产物写到 `<数据目录>/federated-server/<room>/`，进程日志写到
`<数据目录>/logs/federated-server.log`。平台退出时停止服务端；平台重启后服务端处于停止状态、
原房间丢失，需要在「联邦学习 → 服务端」重新启动并重跑实验。监听地址和端口由
`BATTERYLAND_FEDERATED_SERVER_HOST`（默认 `127.0.0.1`）和 `BATTERYLAND_FEDERATED_SERVER_PORT`
（默认 `8317`）决定。操作员令牌由平台在内存中生成，只通过环境交给服务端进程和房间控制进程，
不写入 `.env`、命令行或日志。设计见[联邦学习设计](architecture/federated-learning.md)。

### 自动清理策略

只有两个策略会自动删除数据，定义在 `src/batteryland/storage/pruning.py`，执行器也只有一个：

- **导出缓存**（`exports/`，`export-cache`）：启动时和每次导出后，按 `BATTERYLAND_EXPORT_TTL_SECONDS`
  删除过期的 `*.zip`，再按 `BATTERYLAND_EXPORT_MAX_BYTES` 从最旧的开始删除直到总量不超预算。
  正在下载的租约和刚写入 5 分钟内的文件不会被删除，但仍计入总量。任一设置为 `0` 表示关闭该项限制。
- **训练运行时**（`training/plugins/`，`runtime-revisions`）：启动时删除既不是活动修订、也没有被
  任何已校验实验引用、且不是上一活动修订的运行时目录。活动修订永远不会删除。

除此之外没有自动删除：未被引用的共享工作区、结束实验留下的空目录和崩溃残留都只进入下面的
迁移提案；上传暂存文件和各缓存目录只在报告中列出，需人工处理。

后端日志同时写到 stderr 和 `<数据目录>/logs/backend.log`（可用 `BATTERYLAND_LOG_DIR` 改目录）。
包内日志按 `BATTERYLAND_LOG_LEVEL` 输出，第三方库保持 WARNING；uvicorn 的生命周期日志使用同一组
处理器，访问日志只留在 stderr，避免请求行把日志文件淹没。`backend.log` 单文件 10 MiB 后滚动，
保留份数由 `BATTERYLAND_LOG_BACKUPS` 控制。日志目录不可写时后端只在 stderr 提示并继续启动，不会
因此停止服务；`doctor` 会显示实际日志目录以及是否可写。调度器和目录扫描遇到相同故障时不会每轮
打印完整堆栈：首次记录一次，之后最多每十分钟汇总一次持续时间，恢复时再记录一次。

### 试运行迁移提案

`batteryland storage migrate --dry-run` 只列出清理建议，不创建、移动或删除任何文件，也没有
`--apply`。每个提案都是带类型和原因的记录：

- `empty_experiment_directory`：已结束实验（`succeeded`、`failed`、`cancelled`、`stopped`）下没有
  文件或链接的 `workspace/`、`data-pool/`、`inputs/pretrain/` 和空运行目录。
- `workspace_temp_leftover`：`workspaces/.tmp-*` 中超过一天的创建残留。
- `workspace_unreferenced`：没有任何执行准备/进程回执引用的共享工作区；旧回执可能没有记录指纹，
  删除前必须人工确认。
- `legacy_receipts_directory`：仍然存在的旧版 `inputs/<实验 id>/` 回执目录。

```bash
.venv/bin/python -m batteryland.app.main storage migrate --dry-run
.venv/bin/python -m batteryland.app.main storage migrate --dry-run --data-dir /path/to/var --json
```

普通输出逐条列出提案（按类型排序）；`--json` 输出 `dry_run`、`data_dir` 和每条带 `kind`、`label`、`subject`、
`reason`、`root`、`size_bytes`、`file_count`、`data` 的提案。数据库只以只读 URI 打开；数据库缺失时
只给出不依赖引用关系的文件系统提案。维护者确认后，本版本仍由人工按提案处理；`--apply` 不在这一
步提供。

## 存储报告

`batteryland storage report` 以只读方式列出数据目录中每个已登记位置的文件数、大小和用途，然后按
类别列出发现：未登记的目录或文件、产物与权重文件缺失、没有对应行的实验/权重目录及其反向、
文档存储文件缺失、空目录、目标不存在的符号链接、共享工作区的引用情况、缓存年龄、运行时修订、
数据库备份，以及与 `storage migrate --dry-run` 相同的迁移提案。数据库通过 SQLite 的只读 URI
打开（WAL 为空时使用 `immutable=1`，不创建侧文件），报告本身不会创建、修改或删除任何文件。

```bash
.venv/bin/python -m batteryland.app.main storage report
.venv/bin/python -m batteryland.app.main storage report --data-dir /path/to/var --json
```

`--json` 输出同一组带 `kind`、`severity`（`ok`、`info`、`warning`）的记录，供脚本消费。普通输出
先按根目录给出大小表，再按类别列出警告和提示，最后一行是汇总。阅读漂移项时：`artifact_missing`
和 `checkpoint_file_missing` 表示行引用的文件已经不在磁盘上；`*_orphan` 表示目录和数据库行只剩
一边；`empty_directory`、`dangling_symlink` 是清理候选；`workspace_unreferenced` 需要先确认没有
旧回执引用才能手工删除；`runtime_revision` 标出活动修订和仍被校验输入引用的修订。`doctor` 的
`storage` 行只汇总警告数量和类别，详细内容以报告为准。

## 资源限制

调度器按队列顺序为实验分配 GPU 槽位，默认每块 GPU 同时运行 1 个训练任务，并要求至少 2 GiB 空闲
显存；可用 `BATTERYLAND_MAX_JOBS_PER_GPU` 和 `BATTERYLAND_MIN_FREE_GPU_BYTES` 调整。调度器只管理
当前这一台机器，不抢占、不迁移运行中的任务；资源契约和准入规则见
[任务调度器](architecture/scheduler.md)。

分析索引是独立的 CPU 单槽任务，可与训练任务同时运行。分析并发数默认 4，可用
`BATTERYLAND_ANALYSIS_WORKERS` 调整（1–16）；每个任务独立进程，默认内存上限 8 GiB。

## 升级

DeepPlatform 子模块的修订号随内容清单记录在
`src/batteryland/providers/deeplatform/provider_manifest.json`：平台读取的 provider 文件路径和
SHA-256 必须完全匹配，因此普通副本即使没有 `.git` 目录也能运行，provider 处于相同内容的另一个
提交也不会被误判。

升级 provider 时更新子模块或检出目录，然后：

```bash
.venv/bin/python -m batteryland.providers.deeplatform.provider_manifest --update
# 提交更新后的清单
.venv/bin/python -m batteryland.providers.deeplatform.provider_manifest --check
```

`batteryland doctor` 也按同一份清单校验。升级后会使用独立的运行时目录，已上传组件会迁移，旧实验
记录不改写。provider 的接入方式、任务参数和进一步说明见
[自定义划分训练接入](integrations/deeplatform-custom-split.md)与
[编写训练 provider](integrations/writing-a-provider.md)。

数据库迁移在后端启动时自动应用。已应用的迁移文件如果被修改，启动会拒绝继续并指出文件，避免旧的
数据库结构被静默带偏；恢复原文件或在数据副本上重新迁移。

### 迁移前备份与 0025 的数据修正

数据库落后于迁移 head 时，后端在升级前先用 SQLite 在线备份 API 写到
`<数据目录>/backups/platform-<UTC 时间戳>-pre-<当前 revision>.sqlite`，只保留最新的两份。
数据库已经处于 head 时不做备份；备份失败时升级不会开始，启动失败信息会指出备份目标、当前 revision
和失败原因。迁移完成后启动过程执行一次 `PRAGMA optimize`，更新查询规划器使用的统计信息。

迁移 `0025_storage_hygiene` 修正已有数据并调整索引：

- 上传权重包写出的 `artifacts.relative_key` 原本相对 `checkpoints/`，下载却按数据目录解析，因此
  产物页下载不到。迁移只在 `checkpoints/<bundle>/<file>` 确实存在（且不是符号链接）时改写该行；
  文件缺失的行保持原样，数量写进迁移日志。
- 删除 `metrics.record_type='final'` 行。最终指标由结果文档提供，比较和图表读的是结果文档。
- 删除 owner 已不存在的 `experiment_draft` 文档，即删除实验时留下的孤儿草稿。
- 删除与主键重复的 `ix_validated_input_head`；把实验筛选用的五个 `(字段, created_at)` 索引和
  domains 索引改成按 `lower(...)` 的表达式索引，过滤谓词才能命中；补齐分析记录、电池文件名、等待
  队列、划分列表、电池分析状态和资源快照的索引。降级会恢复索引，但**不会**恢复上面三类被判定为
  错误或无人读取的数据。

`experiments.template_document_id` 仍然保留为未映射的死列；删除它需要重建实验主表，风险大于收益。
作业种类与分析记录种类的约束仍保持现状；放宽它们需要重建表，暂不处理；执行回执的新增列已经随
`0026_execution_receipts` 加上（可空的 `executions.prepare_receipt`），由启动时的回执对账
从文件日志补齐缺失的行。

迁移 `0029_backfill_analysis_index_run` 为分析记录启用之前的分析补一条「分析索引（补录）」
记录：当 `analysis_runs` 还没有任何 `battery_index` 记录而 `battery_analysis_status` 有数据时，
按状态行汇总已分析数和总数并写入起止时间；参数带 `backfilled: true`，降级只删除这一条补录记录。
分析记录页和它的读取接口已经移除，这条历史记录仍留在表中，新记录继续由分析索引任务和域差异
分析写入。该迁移和其他迁移一样在下次后端启动时自动应用。

在真实数据上演练迁移：

```bash
scripts/rehearse-migration.sh /path/to/var /tmp/opencode/bl-migration-rehearsal
```

脚本用 SQLite 在线备份 API 生成一致副本，复制 `checkpoints/` 后通过应用自身的 `Database.initialize()`
升级，只读原始的 `var/`。演练后检查副本的 `PRAGMA integrity_check`、`PRAGMA foreign_key_check`、
索引和行数，再决定是否让生产实例启动升级。

从备份恢复：先停止后端，确认 `platform.sqlite-wal`/`platform.sqlite-shm` 不再被占用，把备份文件复制
回 `<数据目录>/platform.sqlite`（并移除旧的 `-wal`/`-shm`），再启动后端。恢复后数据库会再次经历同一
迁移路径。

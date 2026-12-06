# BatteryLand

BatteryLand 是用于管理电池数据、创建实验并查看训练结果的平台。后端使用 FastAPI 和
SQLite，前端使用 React；训练由独立 Python 环境运行。
侧栏“数据”包含电池与数据集、电池详情、数据概览和多曲线对比等页面。电池与数据集页面
集中完成物理目录浏览、电池选择以及带训练/验证/测试分组的版本化数据集管理。数据模型和
流程说明见[电池与数据集工作台](docs/architecture/data-workspace.md)。已完成实验可以导出
ONNX 部署包，说明见[模型导出](docs/architecture/model-export.md)。
维护后端时，可从[后端目录导航](docs/architecture/backend-layout.md)找到各条业务链路的入口。
任务调度器的资源契约、准入规则、状态机和扩展方式见[任务调度器](docs/architecture/scheduler.md)。
与 DeepPlatform 的协作规范（草案）见[协作规范](docs/integrations/deeplatform-conventions.md)。
联邦学习的范围、划分、策略接口和实现顺序见[联邦学习设计](docs/architecture/federated-learning.md)。

## 环境要求

- Linux
- Python 3.14 或更高版本、[uv](https://docs.astral.sh/uv/)
- [Bun](https://bun.sh/) 1.4 或更高版本
- 实际运行 GPU 训练时需要 NVIDIA GPU 和兼容驱动

## 克隆

使用递归克隆以同时获取 DeepPlatform 子模块：

```bash
git clone --recurse-submodules https://github.com/WangWindow/BatteryLand.git
cd BatteryLand
```

## 安装

安装后端和开发依赖：

```bash
uv python install 3.14
uv sync --python 3.14
```

安装前端依赖前，先确认 `bun --version` 为 1.4 或更高；旧版无法读取当前锁文件：

```bash
cd src/batteryland_ui
bun install --frozen-lockfile
cd ../..
```

若要运行训练任务并导出 ONNX 模型，再安装独立的训练/导出依赖环境（包含 PyTorch，下载时间较长）：

```bash
UV_PROJECT_ENVIRONMENT=.venv-training uv sync --python 3.14 \
  --only-group training --only-group deploy
```

## 数据准备

数据文件不随仓库克隆。BatteryLife 数据默认从 `/data/BatteryLife_Processed` 读取；若实际目录不同，在 `.env` 中修改：

```dotenv
BATTERYLAND_DATASET_ROOTS=/绝对路径/数据目录
```

多个目录用英文逗号分隔，别名取每个文件夹名。需要显式别名时仍可使用高级形式：

```dotenv
BATTERYLAND_SOURCE_ROOTS={"battery_life":"/绝对路径/数据目录"}
```

电池详情、数据概览和多曲线对比使用平台的分析服务按需读取数据，不再需要 `prepare` 命令。首次打开某块电池时通常几秒内完成；仍未就绪时页面会轮询结果。在“数据概览”点击“建立分析索引”会创建一个持久化的调度任务，由任务调度器在后台批量分析全部电池，并可暂停、继续或取消；服务重启后任务保留为暂停状态，操作员可以继续。分析结果保存在平台 SQLite，内容完全相同的副本只分析一次；原始数据目录只读。

### 数据集描述文件（可选）

新增数据集只需要管理员把数据文件夹放到服务器上，并让
`BATTERYLAND_DATASET_ROOTS`（或 `BATTERYLAND_SOURCE_ROOTS`）指向它；平台的后端和前端只负责
索引，不需要改代码。每个数据集根目录的顶层可以放一个可选的
`batteryland.datasets.json`，用来描述根目录本身、寿命标签目录、seen/unseen 标签目录和内置切分
清单目录。示例见 [`docs/examples/batteryland.datasets.json`](docs/examples/batteryland.datasets.json)，
详细格式见[电池分析服务](docs/integrations/battery-analysis.md#数据集描述文件可选)。

- 只有 `schema` 是必需的，当前为 `1`；没有这个文件时行为与以前完全一致。
- 所有目录字段都相对于该根目录，绝对路径、指向根目录之外的路径或缺失目录不会让扫描失败，
  只会作为问题显示在 `GET /api/v1/dataset-roots`。
- 描述文件里的 `labels`、`seen_unseen_labels`、`splits` 优先于 provider 检出目录中的同名
  内容；没有描述文件或字段省略时继续使用 provider 的默认内容。数据自带标签按文件名精确匹配，
  provider 自带的 Tongji `-#N` 兼容规则只用于 provider 标签。
- 管理员不需要上传文件到浏览器，也不需要在数据库中登记；下一次目录扫描会自动发现新文件夹和
  新描述文件。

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
.venv/bin/python -m batteryland.main doctor
```

| 设置 | 环境变量 | 默认值 |
| --- | --- | --- |
| 数据目录 | `BATTERYLAND_DATA_DIR` | `var` |
| 数据集位置（逗号分隔；别名取文件夹名，默认目录的别名固定为 `battery_life`） | `BATTERYLAND_DATASET_ROOTS` | `/data/BatteryLife_Processed` |
| 数据集别名映射（高级，JSON） | `BATTERYLAND_SOURCE_ROOTS` | 未设置 |
| 训练 provider 插件 | `BATTERYLAND_PROVIDER` | `deeplatform` |
| DeepPlatform 检出目录 | `BATTERYLAND_PROVIDER_ROOT` | `src/deeplatform` |
| 训练环境解释器 | `BATTERYLAND_TRAINING_PYTHON` | `.venv-training/bin/python` |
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
| 目录扫描间隔（秒） | `BATTERYLAND_CATALOG_SCAN_INTERVAL_SECONDS` | `120`（≥15） |
| 启动时自动扫描目录 | `BATTERYLAND_AUTO_INDEX_CATALOG` | `1` |
| 日志级别 | `BATTERYLAND_LOG_LEVEL` | `INFO` |
| 日志目录 | `BATTERYLAND_LOG_DIR` | `<数据目录>/logs` |
| 滚动日志保留份数 | `BATTERYLAND_LOG_BACKUPS` | `5`（0–50） |
| 校验回执签名密钥 | `BATTERYLAND_VALIDATION_SECRET` | 空；启动脚本会在数据目录生成 |
| 使用其他 `.env` 文件 | `BATTERYLAND_ENV_FILE` | 项目根目录 `.env` |

任何变量的值无效时，启动会失败并指出变量名以及期望的类型或范围，不会再静默回退。

后端日志同时写到 stderr 和 `<数据目录>/logs/backend.log`（可用 `BATTERYLAND_LOG_DIR` 改目录）。
包内日志按 `BATTERYLAND_LOG_LEVEL` 输出，第三方库保持 WARNING；uvicorn 的生命周期日志使用同一组
处理器，访问日志只留在 stderr，避免请求行把日志文件淹没。`backend.log` 单文件 10 MiB 后滚动，
保留份数由 `BATTERYLAND_LOG_BACKUPS` 控制。日志目录不可写时后端只在 stderr 提示并继续启动，不会
因此停止服务；`doctor` 会显示实际日志目录以及是否可写。调度器和目录扫描遇到相同故障时不会每轮
打印完整堆栈：首次记录一次，之后最多每十分钟汇总一次持续时间，恢复时再记录一次。

调度器按队列顺序为实验分配 GPU 槽位，默认每块 GPU 同时运行 1 个训练任务，并要求至少 2 GiB 空闲显存；可用 `BATTERYLAND_MAX_JOBS_PER_GPU` 和 `BATTERYLAND_MIN_FREE_GPU_BYTES` 调整。分析索引是独立的 CPU 单槽任务，可与训练任务同时运行。


数据质量核验、前 100 条 Cycle 完整性核验和统一数据清单都从同一份分析结果生成。统一清单只有在全部电池分析完成后才能下载。分析并发数默认 4，可用 `BATTERYLAND_ANALYSIS_WORKERS` 调整（1–16）；每个任务独立进程，默认内存上限 8 GiB。计算口径、接口和存储说明见[电池分析服务](docs/integrations/battery-analysis.md)。

平台原有的电池目录会在启动后自动扫描数据文件；这项扫描只读取文件清单，不解析电池内容。未配置 BatteryLife 数据时，平台的其他功能仍可启动。

## DeepPlatform 训练集成

训练 provider 的修订号仍是 `12fb1951e015a3ee279b4e61778d2e916e762d35`，但身份由提交在
`src/batteryland/providers/deeplatform/provider_manifest.json` 的内容清单决定：平台读取的 provider 文件路径和
SHA-256 必须完全匹配，因此普通副本即使没有 `.git` 目录也能运行，provider 处于相同内容的另一个提交也不会被误判。
升级 provider 时更新子模块或检出目录，运行
`python -m batteryland.providers.deeplatform.provider_manifest --update`，然后提交更新后的清单；`--check`
和 `batteryland doctor` 都会按同一份清单校验。升级后使用独立的运行时目录，已上传组件会迁移，旧实验记录不改写。
后端核心只依赖 `batteryland.provider` 契约；DeepPlatform 的实现全部在
`src/batteryland/providers/deeplatform` 插件包内，换 provider 时通过 `BATTERYLAND_PROVIDER` 选择插件。
任务语义集中在后端一张任务表：普通训练、微调和评估由 `GET /api/v1/training/tasks` 暴露
（含 `kind`、`requires_checkpoint`、`evaluation_only` 和构造参数描述）。
`GET /api/v1/training/config-schema` 返回由当前训练运行时生成的 YAML JSON Schema，包含上传组件。
微调、LPFT、知识蒸馏和 L2SP 都使用受管 checkpoint bundle；详见
[自定义划分训练接入](docs/integrations/deeplatform-custom-split.md)。

需要接入新的训练框架时，插件契约、运行文件要求和选择方式见
[编写训练 provider](docs/integrations/writing-a-provider.md)；`tests/providers/fake_provider.py`
是一个可运行的最小参考实现。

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
因为一个数据目录同一时间只由一个后端管理。

## 运行文件

数据库、运行状态、日志和实验产物默认保存在项目的 `var/` 目录。更多启动选项可查看
`./scripts/run.sh --help`。

# BatteryLand

BatteryLand 是用于管理电池数据、创建实验并查看训练结果的平台。后端使用 FastAPI 和
SQLite，前端使用 React；训练由独立 Python 环境运行。
侧栏“数据”包含电池与数据集、电池详情、数据概览和多曲线对比等页面。电池与数据集页面
集中完成物理目录浏览、电池选择以及带训练/验证/测试分组的版本化数据集管理。数据模型和
流程说明见[电池与数据集工作台](docs/architecture/data-workspace.md)。已完成实验可以导出
ONNX 部署包，说明见[模型导出](docs/architecture/model-export.md)。
维护后端时，可从[后端目录导航](docs/architecture/backend-layout.md)找到各条业务链路的入口。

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

数据文件不随仓库克隆。BatteryLife 数据默认从 `/data/BatteryLife_Processed` 读取；若实际目录不同，在启动服务前设置：

```bash
export BATTERYLAND_SOURCE_ROOTS='{"battery_life":"/绝对路径/数据目录"}'
```

电池详情、数据概览和多曲线对比使用平台的分析服务按需读取数据，不再需要 `prepare` 命令。首次打开某块电池时通常几秒内完成；仍未就绪时页面会轮询结果。在“数据概览”点击“建立分析索引”会创建一个持久化的调度任务，由任务调度器在后台批量分析全部电池，并可暂停、继续或取消；服务重启后任务保留为暂停状态，操作员可以继续。分析结果保存在平台 SQLite，内容完全相同的副本只分析一次；原始数据目录只读。

调度器按队列顺序为实验分配 GPU 槽位，默认每块 GPU 同时运行 1 个训练任务，并要求至少 2 GiB 空闲显存；可用 `BATTERYLAND_MAX_JOBS_PER_GPU` 和 `BATTERYLAND_MIN_FREE_GPU_BYTES` 调整。分析索引是独立的 CPU 单槽任务，可与训练任务同时运行。

数据质量核验、前 100 条 Cycle 完整性核验和统一数据清单都从同一份分析结果生成。统一清单只有在全部电池分析完成后才能下载。分析并发数默认 4，可用 `BATTERYLAND_ANALYSIS_WORKERS` 调整（1–16）；每个任务独立进程，默认内存上限 8 GiB。计算口径、接口和存储说明见[电池分析服务](docs/integrations/battery-analysis.md)。

平台原有的电池目录会在启动后自动扫描数据文件；这项扫描只读取文件清单，不解析电池内容。未配置 BatteryLife 数据时，平台的其他功能仍可启动。

## DeepPlatform 训练集成

训练 provider 固定在子模块提交 `12fb1951e015a3ee279b4e61778d2e916e762d35`；升级后使用独立的运行时目录，
已上传组件会迁移，旧实验记录不改写。任务语义集中在后端一张任务表：普通训练、微调和评估由
`GET /api/v1/training/tasks` 暴露（含 `kind`、`requires_checkpoint`、`evaluation_only` 和构造参数描述）。
`GET /api/v1/training/config-schema` 返回由当前训练运行时生成的 YAML JSON Schema，包含上传组件。
微调、LPFT、知识蒸馏和 L2SP 都使用受管 checkpoint bundle；详见
[自定义划分训练接入](docs/integrations/deeplatform-custom-split.md)。

## 启动

在项目根目录运行：

```bash
./scripts/run.sh
```

本机浏览器访问 <http://localhost:5173>；从其他电脑访问服务器时，将 `localhost` 换成服务器地址。后端 API 文档位于
<http://127.0.0.1:8000/docs>。按 `Ctrl+C` 可同时停止服务。只启动后端可运行
`./scripts/run.sh --services-only`。

如果默认端口已被占用，脚本会在启动前说明是哪个进程占用的，并给出处理方式；加 `--auto-port`
会自动改用空闲端口。同时运行第二个实例时，还要用 `BATTERYLAND_DATA_DIR` 指定另一个数据目录，
因为一个数据目录同一时间只由一个后端管理。

## 运行文件

数据库、运行状态、日志和实验产物默认保存在项目的 `var/` 目录。更多启动选项可查看
`./scripts/run.sh --help`。

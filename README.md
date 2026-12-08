# BatteryLand

BatteryLand 把电池数据、数据集划分、训练与联邦实验、结果分析放在同一个工作台。后端是
FastAPI + SQLite，前端是 React；训练交给可替换的 provider，默认使用随仓库检出的 DeepPlatform。

> **当前状态**：单机部署；**尚未提供登录与身份验证**，默认监听 `0.0.0.0`，请只在可控网络中
> 使用，或改为仅本机访问（见下）。训练和模型导出需要单独的 Python 训练环境与兼容的 NVIDIA
> GPU；电池数据不随仓库提供。

## 快速开始

准备：Linux、Python 3.14 + [uv](https://docs.astral.sh/uv/)、[Bun](https://bun.sh/) 1.4 或更高；
运行训练或导出时另需 NVIDIA GPU 与驱动。

1. 递归克隆，连同 DeepPlatform 子模块：

   ```bash
   git clone --recurse-submodules https://github.com/WangWindow/BatteryLand.git
   cd BatteryLand
   ```

2. 安装后端、前端（以及可选的训练环境）：

   ```bash
   uv python install 3.14
   uv sync --python 3.14
   (cd src/batteryland_ui && bun install --frozen-lockfile)
   ```

   需要训练或导出 ONNX 时，再安装独立的训练环境（含 PyTorch，下载较久）：

   ```bash
   UV_PROJECT_ENVIRONMENT=.venv-training uv sync --python 3.14 \
     --only-group training --only-group deploy
   ```

3. 指向数据目录。默认读取 `/data/BatteryLife_Processed`；目录不同时：

   ```bash
   cp .env.example .env
   # 编辑 BATTERYLAND_DATASET_ROOTS=/绝对路径/数据目录（多个用英文逗号分隔）
   ```

4. 启动：

   ```bash
   ./scripts/run.sh
   ```

   首次启动会在缺少 `.env` 时从 `.env.example` 创建它、按需构建前端，然后只运行一个后端
   进程，由它同时提供 UI 和 API。

**成功的标志**：终端打印实际使用的位置和界面地址；浏览器打开 <http://localhost:8000/>（从其他
电脑访问时换成服务器地址）能看到侧栏的「数据」「实验」「分析」，API 文档在同一地址的 `/docs`。
侧栏的「使用指南」位于 `/guide`，分为 11 页。`Ctrl+C` 停止服务。机器或配置有问题时先运行
`./scripts/run.sh --doctor`，它只检查、不启动。

只允许本机访问时，在 `.env` 里设 `BATTERYLAND_BACKEND_HOST=127.0.0.1`，再用 SSH 隧道转发
`8000` 端口。端口被占用时脚本会指出占用进程，`--auto-port` 会自动换用空闲端口；同时运行第二个
实例必须用 `BATTERYLAND_DATA_DIR` 指定另一个数据目录，因为一个数据目录同一时间只由一个后端管理。

## 能做什么

- **数据**：按物理目录浏览电池，维护带训练/验证/测试分组的版本化数据集；电池详情、数据概览和
  多曲线对比按需读取，全部电池的批量分析放进后台索引任务。见
  [电池与数据集工作台](docs/architecture/data-workspace.md)与
  [电池分析服务](docs/integrations/battery-analysis.md)。
- **实验**：一屏完成创建与校验，保存为草稿后在实验详情页显式提交训练；调度器按队列顺序分配
  GPU 槽位。微调、评估、LPFT、知识蒸馏和 L2SP 通过权重包运行；完成的实验可以导出自包含的
  ONNX 部署包。见[任务调度器](docs/architecture/scheduler.md)与
  [模型导出](docs/architecture/model-export.md)。
- **联邦学习**：本仓库作为联邦学习的客户端，把训练成员划分给多个客户端（版本化的「联邦划分」），
  以 FedAvg、FedProx、FedOpt 或 SCAFFOLD 在本机训练并上传；房间、调度和聚合由独立服务端项目
  `BatteryLand-server` 负责，平台准备好的运行目录可以加入服务端的房间。平台里的联邦实验本身
  仍由进程内 runner 跑通，接到服务端的方式待定。见
  [联邦学习设计](docs/architecture/federated-learning.md)。
- **维护**：`batteryland storage report` 只读地列出数据目录里每个位置的大小、数据库与磁盘的
  不一致、孤儿目录和失效链接；`batteryland storage migrate --dry-run` 只列出可以清理的迁移提案，
  不会删除任何文件。见[部署与配置](docs/deployment.md)。
- **捆绑包**：以后可以拆成插件的功能按[捆绑包清单 v1](docs/schemas/README.md) 描述；
  `batteryland bundle verify` 不运行任何代码就能校验一个目录，界面上的「捆绑包」页只读地列出它们。
  目前还没有加载或启用捆绑包的能力。
- **组件与权重**：组件库支持禁用、启用、删除、恢复与更新；权重包统一上传、编辑、下载和被实验
  引用。与 DeepPlatform 的适配在一个插件包里，换 provider 只改 `BATTERYLAND_PROVIDER`；契约与
  选择方式见[编写训练 provider](docs/integrations/writing-a-provider.md)。

## 文档

**使用**：[电池与数据集工作台](docs/architecture/data-workspace.md) ·
[电池分析服务](docs/integrations/battery-analysis.md) ·
[模型导出](docs/architecture/model-export.md) ·
[电池域差异分析](docs/integrations/domain-shift.md) ·
[UI 设计规范](docs/architecture/ui-design-system.md)

**训练与集成**：[自定义划分训练接入](docs/integrations/deeplatform-custom-split.md) ·
[编写训练 provider](docs/integrations/writing-a-provider.md) ·
[联邦学习设计](docs/architecture/federated-learning.md)（客户端库与服务端分离） ·
[与 DeepPlatform 的协作规范（草案）](docs/integrations/deeplatform-conventions.md) ·
[原生联邦学习任务需求](docs/integrations/deeplatform-federated-request.md)

**规划**：[开发计划与待办](docs/plan.md) · [插件系统设计提案](docs/architecture/plugin-system.md) ·
[捆绑包清单 v1](docs/schemas/README.md)

**部署与维护**：[部署与配置](docs/deployment.md)（安装、`.env`、启动选项、日志、资源限制、升级、
迁移前备份、存储报告） · [任务调度器](docs/architecture/scheduler.md) ·
[后端目录导航](docs/architecture/backend-layout.md)

## 目录

| 路径 | 内容 |
| --- | --- |
| `src/batteryland` | 后端，命名空间包，按业务分目录；入口与组装见 `container.py`、`api/app.py` |
| `src/batteryland/providers/deeplatform` | DeepPlatform 插件，唯一了解训练框架的代码 |
| `src/batteryland_federated` | 联邦学习客户端库（uv 工作区成员，发行版 `batteryland-federated`） |
| `src/batteryland_ui` | React 前端（Tailwind CSS + shadcn/ui + lucide） |
| `src/deeplatform` | DeepPlatform 子模块检出；只读，身份由内容清单决定 |
| `scripts` | 启动与维护脚本（`run.sh`、API 类型生成、provider 清单、迁移演练、联邦算法对照） |
| `tests` | 后端单元、集成、契约、架构与真实训练验收测试 |
| `docs` | 使用说明、架构与集成文档 |

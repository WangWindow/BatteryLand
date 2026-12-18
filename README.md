# BatteryLand

BatteryLand 是一个在本机运行的电池数据研究工作台。它把 BatteryLife 数据的浏览与质量检查、数据集划分、寿命预测模型的配置与训练，以及迁移学习对照、域差异分析和单机联邦模拟放在同一个界面里，任务、结果和产物由同一个本地服务管理。

本版本面向一名使用者管理的单台服务器：没有登录和多用户权限隔离，数据源、上传的模型和组件都必须是可信文件。寿命预测的目标是寿命终点（EOL），计算和展示以圈为单位。联邦学习用 Flower 在单机上模拟。

## 功能

- **数据接入与浏览**：登记服务器上的 BatteryLife 目录或上传本机文件，查看放电容量、循环信号和增量容量曲线。
- **分析索引**：批量提取每块电芯的材料、容量、协议和信号质量，在概览中查看组成、分布和退化轨迹。
- **数据集与划分**：保存固定的数据集版本，按比例随机、手动指定或仅推理的方式划分训练、验证和测试组；重复或冲突的电芯会被排除并说明原因。
- **实验**：用 YAML 配置实验，沿用 DeepPlatform 的组件形式，带校验和修订历史。可以上传自定义的模型、损失函数、优化器、学习率调度器和钩子。
- **运行与结果**：任务排队并分配显卡，实时查看日志，比较预测与误差，下载归档或核对复现条件。
- **迁移学习与域分析**：比较不同微调策略、目标域样本量和随机种子的效果，诊断两个域之间的差异。
- **联邦模拟**：在单机上模拟 2 至 8 个客户端，支持 FedAvg、FedProx、FedOpt 和 SCAFFOLD。
- **模型库**：导入 ONNX 模型或兼容的训练权重进行评估，导出 ONNX 模型和 CPU 推理包。
- **Python 环境管理**：登记已有解释器或创建推荐环境，并按功能关联。

## 技术栈

| 部分 | 技术 |
| --- | --- |
| 界面 | React 19、Ant Design 6、TanStack Query、ECharts、Monaco Editor，由 Vite 构建 |
| 服务 | Bun 单进程，同时提供页面和 API；Hono 路由，SQLite（`bun:sqlite`）保存状态，Ajv 校验请求 |
| 计算 | Python 包 `batteryland_compute`，由服务按需启动子进程；基础依赖是 NumPy 和 Polars，PyTorch（CUDA）、Flower、scikit-learn、ONNX 和 ONNX Runtime 按功能安装 |
| 接口约定 | `src/contracts/` 中的 TypeScript 类型与 JSON Schema，约定界面、服务与 Python 子进程之间交换的数据 |
| 文档 | Markdown 与 MDX，由服务编译为工作台内的手册 |

## 环境要求

| 场景 | 要求 |
| --- | --- |
| 从源码运行、检查和打包 | Linux x86-64；Bun 1.4.5，uv 在创建环境和安装依赖时使用，Ruff 只用于检查脚本；首次启动需要访问依赖仓库 |
| 计算环境 | 64 位 CPython 3.12 到 3.14（推荐 3.14），可以由工作台创建。训练、权重校验、模型导出和模型特征分析需要 NVIDIA 显卡；只浏览数据或使用 ONNX 推理时不需要 |
| 独立发行包 | Windows x64 或 Linux x86-64（glibc），自带运行时和 uv，启动无需预装 Python、Bun 或 Git |

## 从源码启动

```bash
git clone --recurse-submodules https://github.com/WangWindow/BatteryLand.git
cd BatteryLand
./scripts/run.sh
```

实验配置依赖 DeepPlatform 的组件注册实现，它在子模块 `src/deeplatform` 中，所以克隆时要带上子模块。如果只有主仓库，在项目根目录运行 `git submodule update --init -- src/deeplatform`。

`run.sh` 会按锁文件安装依赖、构建界面并启动服务，然后在终端打印地址，默认是 `http://127.0.0.1:8000/`。用浏览器打开这个地址，页面底部显示“本机已连接”即可操作；回到终端按 `Ctrl+C` 停止服务。

启动和浏览不需要 Python。第一次查看曲线或训练时，在“环境”页登记已有解释器或创建推荐环境，再按[快速开始](docs/usages/quickstart/index.mdx)完成第一个实验。

Windows 请使用独立发行包，它由 Linux x86-64 上的 `./scripts/release.sh` 生成，步骤见[检查与交付](docs/development/release/index.md)，目标机器上的操作见[安装与访问](docs/usages/start/index.md)。修改代码后运行 `./scripts/check.sh`，它会检查脚本、格式、类型、文档链接和计算包。

## 文档

- [使用指南](docs/usages/index.md)：安装与访问、Python 环境、数据接入、数据集与划分、实验、运行与结果、模型库、设置与排查。
- [开发文档](docs/development/index.md)：开发环境、核心概念、架构与数据流、计算与缓存、接口参考、扩展计算能力和检查与交付。
- [关于 BatteryLand](docs/about/index.md)：适用范围、限制和相关资料。

工作台内点击活动栏底部的“文档”或按 `F1`，可以打开同一份手册。

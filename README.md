# BatteryLand

BatteryLand 是面向电池寿命预测的单用户研究工作台。

## 启动

| 运行位置 | 启动方式 |
| --- | --- |
| Windows x64 | 双击 `BatteryLand.exe`，浏览器自动打开 |
| Linux x86-64（glibc） | 在解压目录执行 `./scripts/run.sh`，打开终端打印的地址 |
| 远程 Linux 服务器 | 在服务器上启动，再按[远程访问说明](docs/usages/start/index.md#从另一台电脑访问)转发端口 |

服务默认监听地址为 `http://127.0.0.1:8000/`。

## 准备数据和环境

1. 在运行服务的电脑上按需[关联 Python 解释器](docs/usages/environments/index.mdx)。支持 64 位 CPython 3.12 至 3.14。
2. 只分析数据时，准备“电芯曲线”环境。在“目录”[登记数据或上传文件](docs/usages/data/index.md)，勾选电芯，[建立分析索引](docs/usages/data/indexing/index.md)，再从底部购物车[保存数据集与划分](docs/usages/datasets/index.md)。
3. 运行模型实验时，准备“模型训练”环境，检查可见的 NVIDIA 显卡和 CUDA 版 PyTorch。在“实验”按名称打开草稿、进度和结果。联邦模拟从“联邦”进入。

| 想完成的任务 | 直接查看 |
| --- | --- |
| 训练和比较多个模型 | [编辑实验 YAML](docs/usages/experiments/index.md) · [对比结果](docs/usages/runs/index.md#比较两个模型) |
| 验证已有模型能否迁移 | [微调与可选对照](docs/usages/experiments/transfer/index.md) |
| 在不同客户端之间聚合模型 | [单机联邦模拟](docs/usages/federation/index.md) |
| 用已有模型预测或交付推理代码 | [评估训练权重](docs/usages/models/evaluation/index.md) · [导出 ONNX 推理包](docs/usages/models/export/index.md) |
| 查找失败原因或迁移用户库 | [任务与日志](docs/usages/runs/logs/index.md) · [设置与备份](docs/usages/settings/index.md) |

## 从源码启动

在 Linux x86-64 上准备 Git、`package.json` 指定的 Bun 和 Python 3（建议 3.12 至 3.14）。构建工作台时，Python 标准库负责读取 DeepPlatform 组件声明。使用完整源码包可直接进入项目目录运行 `./scripts/run.sh`。从 Git 获取源码时执行以下命令。

```bash
git clone --recurse-submodules https://github.com/WangWindow/BatteryLand.git
cd BatteryLand
./scripts/run.sh
```

已有主仓库时，在根目录执行 `git submodule update --init -- src/deeplatform`，再启动工作台。开发检查使用 `./scripts/check.sh`，制作发行包使用 `./scripts/release.sh`。依赖和输出位置见[检查与交付](docs/development/release/index.md)。

React 界面和 HTTP API 由同一个 Bun 服务提供。SQLite 保存用户库，Python 子进程按需执行数据分析与 DeepPlatform 实验。详见[架构与数据流](docs/development/design/index.md)。

## 手册

点击工作台左下方的“文档”，或在编辑器外按 `F1`。也可以直接阅读[使用指南](docs/usages/index.md)、[开发文档](docs/development/index.md)和[适用范围](docs/about/index.md)。

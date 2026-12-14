# BatteryLand

在同一个工作台浏览电池数据、划分训练集、运行 DeepPlatform 实验并比较结果。
联邦演示用两个本机客户端分别训练，聚合服务只接收模型更新、签名、样本数和指标。

## 快速开始

需要 Linux、Python 3.14、[uv](https://docs.astral.sh/uv/) 和 [Bun](https://bun.sh/) 1.4+。
训练、联邦演示和模型导出还需要 NVIDIA GPU 和驱动。

```bash
git clone --recurse-submodules https://github.com/WangWindow/BatteryLand.git
cd BatteryLand
uv sync --locked --python 3.14
(cd src/batteryland_ui && bun install --frozen-lockfile)

# 只浏览数据时可跳过训练环境
UV_PROJECT_ENVIRONMENT=.venv-training uv sync --locked --python 3.14 \
  --only-group training --only-group deploy

./scripts/run.sh
```

打开 [工作台](http://localhost:8000/) · [使用指南](http://localhost:8000/guide) ·
[API 文档](http://localhost:8000/docs) · [健康检查](http://localhost:8000/health)。
远程访问时把 `localhost` 换成服务器地址。按 `Ctrl+C` 停止。

首次启动会创建 `.env` 并构建前端。电池文件默认从 `/data/BatteryLife_Processed` 读取。
如果数据在其他位置，启动前设置 `BATTERYLAND_DATASET_ROOTS=/实际路径`。
数据库、日志和实验产物默认写入 `var/`。

## 双客户端演示

1. 打开「联邦学习 → 联邦实验 → [双客户端演示](http://localhost:8000/federated/experiments/demo)」。
2. 选择 CALCE 和 HNEI，保留默认的 2 轮，点「启动演示」。保持页面打开，等待两个客户端加入。
3. 在实验详情切换轮次，查看本地损失和 FedAvg 权重。选择「最终全局模型」查看最后一次聚合后的评估。
4. 点「实验结果 → 最终权重」打开该实验的模型包。

没找到默认数据集？等目录扫描完成，或另选两份电池不重叠、训练/验证/测试组均非空的划分。

## 文档

| 任务 | 入口 |
| --- | --- |
| 配置服务、排查启动失败、备份数据库 | [部署与配置](docs/deployment.md) |
| 导入数据、查看曲线 | [数据工作台](docs/architecture/data-workspace.md) · [电池分析](docs/integrations/battery-analysis.md) |
| 训练、调度、导出 | [联邦学习](docs/architecture/federated-learning.md) · [调度器](docs/architecture/scheduler.md) · [模型导出](docs/architecture/model-export.md) |
| 比较数据分布 | [域差异分析](docs/integrations/domain-shift.md) |
| 开发与集成 | [后端目录](docs/architecture/backend-layout.md) · [界面规范](docs/architecture/ui-design-system.md) · [训练接口](docs/integrations/writing-a-provider.md) · [自定义划分](docs/integrations/deeplatform-custom-split.md) |

# BatteryLand 文档

用早期循环信号预测一块电芯的寿命，需要先知道哪些记录可用、哪些电芯参与了训练，以及模型在未见过的电芯上表现如何。[快速开始](./usages/quickstart/index.mdx)带你从一份 BatteryLife 数据走到第一张预测散点图。

1. [使用指南](./usages/index.md) — 接入数据、配置实验、比较和导出结果。
2. [开发文档](./development/index.md) — 从源码启动、调用接口、扩展组件和打包。
3. [关于 BatteryLand](./about/index.md) — 适用范围和参考资料。

## 从手头的任务出发

| 你现在有 | 接下来可以做什么 |
| --- | --- |
| 一台运行工作台的服务器 | [从本机连接服务器](./usages/start/index.md#从另一台电脑访问)，[选择 Python 环境](./usages/environments/index.mdx) |
| 一批电芯文件 | [打开曲线](./usages/data/curves/index.md)，[建立分析索引](./usages/data/indexing/index.md)，[保存划分](./usages/datasets/index.md) |
| 一份已保存的划分 | [训练基线模型](./usages/experiments/index.md#从划分开始训练)，或[只评估已有模型](./usages/models/evaluation/index.md#绑定数据并运行) |
| 一份源模型和另一批电芯 | [判断微调是否改善预测](./usages/experiments/transfer/index.md) |
| 两个或更多客户端的数据 | [在单台服务器上模拟联邦学习](./usages/federation/index.md) |
| 已完成的实验 | [比较两个模型](./usages/runs/index.md#比较两个模型)，[下载产物](./usages/runs/archive/index.md)，[导出 ONNX 推理包](./usages/models/export/index.md) |

在工作台内，用上方搜索框查找术语，按 `Enter` 或 `Shift+Enter` 移到下一处或上一处。点击插图可以放大，点击“返回工作台”继续刚才的操作。

# 关于 BatteryLand

BatteryLand 0.1.0 用于浏览电芯退化信号、预测寿命、比较迁移策略和模拟联邦学习。第一次使用时，可以从[训练一个 CPMLP 模型](../usages/quickstart/index.mdx)开始。

工作台由一位使用者在一台电脑或服务器上运行。数据索引、任务调度和结果归档由本机服务管理。需要计算时，工作台调用 Python 读取信号，或通过 deeplatform 执行实验。可以在本机浏览器访问，也可以通过 SSH 转发连接服务器。

## 范围与限制

- 寿命预测目标为 EOL。计算和展示均以圈为单位。请核实各数据集的 EOL 定义和标签来源。
- 新实验提供寿命点预测。[结果页](../usages/runs/index.md#预测值与预测区间)可读取含有分位区间的历史结果。
- [联邦学习](../usages/federation/index.md)采用单机 Flower 模拟，服务端可读取各客户端数据。
- 使用训练权重或已导出的 ONNX 模型评估电芯寿命。[ONNX 推理包](../usages/models/export/index.md)支持通过 `--device` 选择 CPU 或 NVIDIA CUDA。
- 数据源和上传组件必须是可信文件。工作台没有多用户权限隔离。

## 数据与方法

- [BatteryLife 数据与预处理说明](https://github.com/Ruifeng-Tan/BatteryLife)
- [BatteryLife 处理后数据集](https://huggingface.co/datasets/Battery-Life/BatteryLife_Processed)
- [BatteryLake 电池数据治理与评估研究](https://arxiv.org/abs/2607.09762)

报告实验时，请注明实际使用的分组、原始数据来源、划分、预处理、权重和版本。设置页显示当前版本和构建标识。

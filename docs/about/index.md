# 关于 BatteryLand

BatteryLand 0.1.0 支持登记或上传 BatteryLife 数据、检查质量、分析退化曲线、划分数据、配置并运行 CPMLP 与 CPTransformer、诊断域差异、比较迁移效果、模拟多客户端联邦训练、导入 ONNX 模型和导出 CPU 推理包。界面、任务调度和数据索引共用一个本地服务。训练、权重校验、原生模型评估和模型导出使用 CUDA。模型库能读取兼容的 DeepPlatform CPMLP 和 CPTransformer 参数。仅使用数据分析和已导出的 ONNX 时可在没有显卡的服务器上运行。

本版本适用于一名使用者管理的单台服务器。工作台、任务调度和结果归档都运行在这台服务器上。Python 子进程按需读取和计算，客户端可在本机或 SSH 转发的浏览器里访问工作台。

## 范围与限制

- 寿命预测目标为 EOL。计算和展示均以圈为单位。请核实各数据集的 EOL 定义和标签来源。
- 联邦学习使用 Flower 在单机上模拟。各客户端共享同一服务器，当前没有安全聚合和差分隐私保证。
- 自定义推理模型使用受约束的 ONNX 接口。轻量化导出面向 CPU，包含 Python 推理代码。
- 数据源和上传模型必须是可信文件。工作台没有多用户权限隔离。

## 数据与方法

- [BatteryLife 数据与预处理说明](https://github.com/Ruifeng-Tan/BatteryLife)
- [BatteryLife 处理后数据集](https://huggingface.co/datasets/Battery-Life/BatteryLife_Processed)
- [BatteryLake 电池数据治理与评估研究](https://arxiv.org/abs/2607.09762)

报告实验时，请注明实际使用的分组、原始数据来源、划分、预处理、权重和版本。设置页显示当前版本和构建标识。

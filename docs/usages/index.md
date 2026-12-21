# 使用指南

第一次使用时，建议先打开一条电芯曲线，确认能读到信号和寿命标签，再建立索引和划分。已经有可用模型时，可以直接选验证组或测试组做评估。

## 第一次使用

1. [安装与访问](./start/index.md) — 启动本机工作台，或连接服务器。
2. [认识工作台](./workbench/index.md) — 找到资源、分屏查看曲线、编辑本机文件。
3. [Python 环境与软件包](./environments/index.mdx) — 关联读取和训练环境，检查依赖。
4. [快速开始](./quickstart/index.mdx) — 用 CALB 电芯训练 CPMLP，查看单块电芯的预测误差。

## 按任务查阅

1. [数据接入与分析](./data/index.md) — 查看数据组成、质量和退化轨迹，比较两组电芯。
2. [数据集与划分](./datasets/index.md) — 确定成员和用途，复制、合并或导入划分。
3. [实验配置与训练](./experiments/index.md) — 编写 YAML、选择设备、[微调已有模型](./experiments/transfer/index.md)。
4. [联邦学习](./federation/index.md) — 配置客户端，比较聚合模型在不同客户端上的表现。
5. [实验进度与结果](./runs/index.md) — 查看指标、对比预测、下载产物和排查失败。
6. [模型库与导出](./models/index.md) — 评估训练权重，导出 ONNX 推理包，按需选择 CPU 或 NVIDIA CUDA。
7. [查看和使用组件](./components/index.mdx) — 替换内置模型、上传损失函数、管理源码版本。

## 维护工作台

1. [设置与排查](./settings/index.md) — 管理存储、备份用户库和处理连接问题。

开发自定义模型时，可以从[组件接入说明](../development/extensions/index.md)开始。

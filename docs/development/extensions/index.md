# 扩展计算能力

## 注册 Python 组件

参照[组件库中的损失函数示例](../../usages/components/index.mdx#上传一个损失函数)准备源码。单个 UTF-8 文件大小上限为 256 KiB。类别和名称取自类或工厂函数的 `@R.<注册域>.register("名称")` 声明。点击**上传组件**时，可下载所选组件的参考源码。

上传时只解析声明。核对注册名称和参数，复制组件页的 YAML 片段替换实验的对应章节。示例将 `loss.type` 设为 `SquaredLoss`，通过 `loss.params.factor` 提供系数。先校验配置，确认数据、组件来源和源码内容，再保存并提交。

运行时调度器把固定版本的组件交给 Python 进程。源码按服务器当前用户权限执行，进程间没有安全隔离。平台不会为组件自动安装任意额外依赖。只登记和执行可信代码。更新源码时保留注册名，检查引用它的实验并重新确认版本。停用前可在组件详情中查看引用。

## 声明评估指标

在 `@R.metric.register` 的指标类里用 `parameter_schema` 约束参数，用 `metric_display` 指定单位、换算倍数和优化方向。下面的声明表示返回值已经是百分数，命中范围取自构造参数 `radius`。

```python
parameter_schema = {"radius": {"type": "number", "exclusiveMinimum": 0, "maximum": 1}}
metric_display = {
    "unit": "%", "higher": True, "minimum": 0, "maximum": 100,
    "relative_tolerance": "radius", "statistic": "relative_hit_percent",
}
```

当所选电芯只占原评估组的一部分时，可选的 `statistic` 决定能否重算指标。可用值见 `src/contracts/compute/metrics.ts`。只有指标定义与统计方式一致时才声明它。例如 `mean_absolute_percentage_error` 返回比例值，若要显示为百分数，还需设置 `scale: 100`。自定义算法可省略 `statistic`，保留整组评估结果。

## 新增内置模型

在 `src/deeplatform/components/models/` 实现网络，用 `@R.model.register` 登记。训练、评估、微调和 ONNX 导出共用网络实现。需要做特征域诊断时，还要支持 `return_embedding`。

在 `src/deeplatform` 目录执行以下命令。前两条静态读取源码，后两条需要该项目的训练依赖。

```bash
python -I -B -S tools/component_catalog.py show model CPMLP --source
python -I -B -S tools/component_catalog.py inspect components/uploaded/model/external_linear.py
python -m tools.component_catalog snapshot
python -m tools.component_catalog snapshot --check
```

`snapshot` 从同一份注册表生成组件目录和 JSON Schema。提交这两个文件后重新构建工作台。工作台首次载入随包清单。更改已安装的组件后，点击**同步 DeepPlatform**，重新读取注册声明并检查已上传组件。

## 让模型参与联邦模拟

在[组件库](../../usages/components/index.mdx)上传并启用 `@R.model.register` 登记的模型即可参与选择，无需为它打包训练示例。已有模型若缺少最新声明，可点击**同步 DeepPlatform**。

- 用类属性 `channels` 按输入顺序声明通道，例如 `channels = ("V", "I", "Q")`。顺序需要和数据工厂一致。
- 模型要能接受 `model(curves, mask)`，为每条样本返回一个寿命预测值。DeepPlatform 静态检查可见的 `forward` 签名。工厂函数返回的模型、继承的方法和实际张量形状仍需运行时确认。
- 若同时提供自定义数据工厂或验证组件，在支持联邦接口后再声明 `capabilities = ("federated",)`。训练集的 `total_filenames` 要与样本逐行对应，同一电芯的多个窗口重复使用同一个文件名。验证组件需支持 `return_predictions=True`，并通过 `used_metric_dict` 提供逐客户端统计所用的指标。

## 接入已有模型

从[训练权重](../../usages/models/evaluation/index.md)创建评估实验。要微调模型，请先完成兼容的基线实验，再从[来源实验](../../usages/experiments/transfer/index.md#从源模型开始)选择权重。独立部署时使用[ONNX 推理包](../../usages/models/export/index.md)。

## 新增计算操作

先在 `src/contracts/compute/` 定义输入输出约定，明确任务读取的数据版本、划分和预处理条件。计算逻辑放在 `src/compute/`，从 `__main__.py` 的操作分派进入。服务端通过 `src/server/runtime/` 启动进程，并接收结果和错误。需要排队或占用 GPU 的长任务还应接入调度器和取消逻辑。新增一种任务时，同时核对 DeepPlatform 注册、`src/contracts/compute/components/catalog.ts` 中的任务类型、配置编译和 `src/server/runs/` 的输入输出处理。组件被注册后，还要显式定义它在工作台里的用途。

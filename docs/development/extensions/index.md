# 扩展计算能力

## 注册 Python 组件

在工作台“组件”页选择要接入的类别。当前接受单文件模型、损失函数、优化器、学习率调度器和钩子。点击“上传组件”，按类别下载示例。每份文件限 256 KiB，使用 UTF-8 编码。以损失函数为例，直接导入注册表并声明注册名称。

```python
from core.register.registryhub import R


@R.loss.register("SquaredLoss")
class Squared:
    def __init__(self, factor: float = 1.0):
        self.factor = factor

    def __call__(self, y_pred, y_true):
        return self.factor * (y_pred - y_true).square().mean()
```

上传时只解析声明。核对注册名称和参数，复制组件页的 YAML 片段替换实验的对应章节。上例将 `loss.type` 设为 `SquaredLoss`，通过 `loss.params.factor` 提供系数。先校验配置，确认数据、组件来源和源码内容，再保存并提交。

运行时调度器把固定版本的组件交给 Python 进程。源码按服务器当前用户权限执行，进程间没有安全隔离。平台不会为组件自动安装任意额外依赖。只登记和执行可信代码。更新源码时保留注册名，检查引用它的实验并重新确认版本。停用前可在组件详情中查看引用。

## 新增基线

内置基线集中在 `src/compute/batteryland_compute/models/`。沿用当前 EOL 输入、输出和训练参数时，在 `cycle.py` 实现网络、加入内置网络列表，在 `catalog.json` 中以类名登记说明及是否使用注意力头。目录的第一项是新实验的默认模型。工作台直接读取这份说明，准备训练环境时会核对目录与网络实现。模型需要保留预测头和特征提取接口，处理短观察窗口。若修改已有模型的权重结构，还需更新计算契约中的模型版本，避免错误恢复旧权重。

从已有的 CPMLP 路径追踪一次输入。先确认观察窗口、通道、每圈点数和张量形状，再核对训练、检查点恢复和导出是否使用同一套网络定义。调整 YAML 字段后，在 deeplatform 中运行 `python -m tools.component_catalog all > schemas/deeplatform.catalog.json` 并提交，工作台的组件目录和参数提示随之更新。

## 接入已有模型

只需对外部模型做 EOL 推理时，可直接按[导入模型与推理](../../usages/models/import/index.md)准备 ONNX 包。要继续训练兼容的模型，请通过[模型库](../../usages/models/index.md)上传权重并核对网络参数。

## 新增计算操作

先在 `src/contracts/compute/` 定义输入输出约定，明确任务读取的数据版本、划分和预处理条件。计算逻辑放在 `src/compute/batteryland_compute/`，从 `__main__.py` 的操作分派进入。服务端通过 `src/server/runtime/` 启动进程，并接收结果和错误。需要排队或占用 GPU 的长任务还应接入调度器、取消逻辑和产物归档。

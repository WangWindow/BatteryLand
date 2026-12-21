# 导出 ONNX 推理包

模型训练完成后，可以把推理包带到另一台电脑使用。目标电脑只需 Python 和包内列出的依赖，无需安装 BatteryLand、DeepPlatform 或 PyTorch。

## 从训练权重导出

1. 打开**模型库**，选择来源实验，核对网络、输入和保存权重的轮次。也可以直接打开已完成的训练实验。
2. 点击**导出 ONNX**，选择精度。首次导出建议用 FP32。
3. 在当前页查看导出进度。导出与训练共用队列。重复提交相同的导出请求时，工作台会定位到已有的任务或可用结果。
4. 展开对应精度的记录，点击 `manifest.json` 核对输入、输出和版本。点击**下载推理包**，解压 `onnx-export.zip`。

| 精度 | 支持的设备 | 选择依据 |
| --- | --- | --- |
| FP32 | CPU、NVIDIA CUDA | 先核对模型输出和输入处理 |
| FP16 | CPU、NVIDIA CUDA | 减少权重体积，保留部分算子的单精度运算 |
| INT8 | CPU | 使用[动态量化](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html)，模型需有可量化的矩阵运算 |

每种精度只生成一个推理包。`manifest.json` 中的 `targets` 列出该模型支持的设备。切换设备时复用 `model.onnx` 和 `infer.py`，按设备选择运行库和[执行提供程序](https://onnxruntime.ai/docs/execution-providers/)。模型库显示的是导出时在 CPU 上测得的耗时，实际部署速度请在目标设备上测量。

## 运行包内示例

在目标电脑准备独立的 64 位 Python 3.12 至 3.14 环境，进入解压目录。根据设备选择下面一组命令。每个环境只安装一份依赖清单，以免两种运行库互相覆盖。

### CPU

```bash
python -m pip install -r requirements-cpu.txt
python infer.py --device cpu
```

### NVIDIA CUDA

在有 NVIDIA 显卡且驱动兼容的电脑上，使用 FP32 或 FP16 推理包。`cuda:0` 指第一块可见显卡，多卡时可换成 `cuda:1` 等。

```bash
python -m pip install -r requirements-cuda.txt
python infer.py --device cuda:0
```

省略 `--device` 时默认使用 CPU。未传入文件时，脚本读取合成输入 `example.npy`，检查模型文件和参考输出。选择 CUDA 时应显示 `CUDAExecutionProvider`。如果初始化失败，脚本会停止，请核对 GPU 编号以及 [CUDA 与 cuDNN 依赖](https://onnxruntime.ai/docs/execution-providers/CUDA-ExecutionProvider.html)。

旧导出记录仍可下载 `cpu.zip` 或 `gpu.zip`，请按原包内的 `README.md` 运行。需要合并包时，从原权重重新导出一次。

## 换成自己的电芯

先看 `manifest.json` 的 `jsonInput`。值为 `true` 时，可以用 `python infer.py cell.json` 读取单块 BatteryLife 电芯的额定容量和 `cycle_data`。请保留原文件名。改名后用 `--cell-name 原文件名.pkl` 指定来源，方便匹配充放电顺序和额定容量。

也可以用 `python infer.py signals.npy` 读取已预处理的 float32 数组。按清单里的 `shape` 和 `channels` 准备输入，`N` 是观察圈数，`P` 是每圈采样点数。

| 输入 | 形状 | 通道与采样方式 |
| --- | --- | --- |
| 充放电曲线 | `[1, N, 3, P]` | V、I、Q，先充电后放电 |
| 容量轴曲线 | `[1, N, 2, 6, 128]` | 充电和放电各 128 点，每个半圈包含 V、I、Q 和相对参考圈的三个变化量 |

容量轴曲线取第 6 至 10 圈与观察窗口的交集作为参考。训练时的标度保存在推理包中。如果旧权重缺少标度，`jsonInput` 为 `false`，请提供按原训练标度处理的 `.npy`，勿用待预测电芯重新拟合。

预处理代码见 `curves.py`。在命令后加 `--benchmark` 可查看会话创建耗时、推理耗时和进程内存。例如 `python infer.py signals.npy --device cuda:0 --benchmark`。

输出的 `eol_cycles` 已还原为寿命圈数。推理包用完整输入窗口预测一次。要与工作台的权重评估对照，请使用相同电芯、相同采样点数，并将评估的起止观察长度都设为模型输入的循环数。多个观察长度的均值与完整窗口的单次预测可能不同。

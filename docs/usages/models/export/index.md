# 导出 CPU 推理包

如果要在另一台电脑上使用训练好的模型，可把模型、输入说明、推理代码和依赖清单一起下载。当前导出目标 `edge_device_type` 为 `cpu`，运行推理包无需启动 BatteryLand 或安装 PyTorch。

## 从训练记录导出

导出在运行工作台的服务器上完成，先检查[模型训练环境](../../environments/index.mdx#配置模型训练)及可用的 NVIDIA 显卡。推理包的目标是 CPU，可以带到没有 NVIDIA 显卡的电脑上使用。

1. 在“实验”打开已完成的训练，或从“模型 → 训练权重”选择来源实验，核对模型名称、输入形状和保存的检查点。
2. 点击**导出 CPU 推理包**。第一次建议选择 FP32，便于和原模型的逐电芯结果对照。
3. 在模型库查看进度。导出与训练共用任务队列，可以取消等待或停止执行。相同运行、权重、精度和格式的请求会复用已有结果。
4. 完成后，点击 `model.onnx` 查看计算图，或打开 `manifest.json` 核对输入与输出。点击**下载推理包**，解压时保留目录结构。

导出时会将标签反标准化并入 ONNX 计算图。模型输出已经是寿命圈数。推理包包含合成输入，原始电芯和 MC Dropout 区间不包含在内。

## 选择导出精度

| 精度 | 适用场景 | 转换方式 |
| --- | --- | --- |
| FP32 | 保留一份可对照原模型的浮点结果 | 使用单精度浮点权重 |
| FP16 | 希望缩小权重体积 | [onnxconverter-common](https://github.com/microsoft/onnxconverter-common) 将权重和矩阵乘转为半精度，层归一化、softmax 等保留 float32 |
| INT8 | 目标设备适合整数矩阵运算 | [ONNX Runtime 动态量化](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html) 对常量矩阵乘的权重按通道量化。若无可量化算子，任务会提示失败 |

三种精度的输入和输出都使用 float32。模型库会显示体积和合成输入下的数值偏差。文件变小未必会缩短推理时间。选择精度前，建议在相同的电芯上[比较预测误差](../index.md#比较导出前后的预测)，并在目标设备上测量耗时。

## 在目标电脑上预测

在装有 Python 3.12 或更高版本的机器上进入解压目录。可以在独立 Python 环境中运行以下命令。首次安装 NumPy 和 [ONNX Runtime](https://onnxruntime.ai/docs/get-started/with-python.html) 需要能取得依赖包。

```bash
python -m pip install -r requirements.txt
python infer.py
```

不带参数时，脚本使用包内的合成输入 `example.npy`，核对模型摘要和参考结果。接下来按手里的数据选择输入方式。

- `python infer.py cell.json` 读取包含额定容量和 `cycle_data` 的单块 BatteryLife 电芯。
- `python infer.py signals.npy` 读取已按相同方式预处理的数组。类型和维度须与 `manifest.json` 一致，例如 `float32 [1, 100, 3, 300]`。

输出的 `eol_cycles` 是预测的寿命圈数。

## 测量目标电脑的推理速度

执行 `python infer.py --benchmark`，也可以在命令末尾加上 `cell.json`。报告会分别列出会话创建耗时、推理耗时和进程峰值常驻内存。

模型清单中的基准耗时使用单块电芯输入和 2 个算子内线程，预热 8 次后统计 80 次推理的中位数和 P95。计时不包括文件读取、预处理和会话创建。比较设备时请使用相同输入，并留意其他任务对负载的影响。

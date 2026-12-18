# 导出 CPU 推理包

1. 在“运行与结果”或“模型库 → 训练权重”选择一次成功的训练，点击“导出 CPU 推理包”，在 FP32 或 INT8 下选择验证最佳或末轮。没有验证组时仅提供末轮。建议先用与训练报告相同的检查点导出 FP32，并核对逐电芯点预测。相同运行、精度、权重与导出格式的重复请求复用已有记录。
2. “模型库”显示任务状态。模型导出与训练共用队列，可以取消排队或中止转换。工作台使用 [PyTorch 的 ONNX 导出器](https://docs.pytorch.org/docs/2.15/onnx.html)，将标签反标准化并入模型，在 CPU 上核对三组样例的转换误差。样例用于核对数值，不代表泛化性能。
3. 选择 INT8 时使用 [ONNX Runtime 动态量化](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html) 处理常量权重的矩阵乘法，按通道量化权重，部分计算仍用浮点。模型输入与输出保持 float32。无可量化算子时任务会失败。模型库列出体积变化和相对训练模型的三组合成输入最大绝对偏差。量化会影响输出，并不保证提速。建议在相同测试电芯上对照原始点预测与实际误差。
4. 点击“下载推理包”。解压后保留目录结构。包内有单文件模型、输入输出清单、Python 推理代码、带版本的依赖清单和合成输入，不包含原始电芯记录。当前的 `edge_device_type` 仅支持 `cpu`。

在装有 Python 3.14 的 Linux x86-64 机器上进入解压目录。可以在独立 Python 环境中运行以下命令。首次安装 NumPy 和 [ONNX Runtime](https://onnxruntime.ai/docs/get-started/with-python.html) 需要能取得依赖包。

```bash
python -m pip install -r requirements.txt
python infer.py
```

不带参数时会核对模型 SHA-256 和合成输入的参考结果。使用 `python infer.py cell.json` 读取含额定容量和 `cycle_data` 的单块 BatteryLife 电芯，或用 `python infer.py signals.npy` 输入按上述方案预处理的数组。维度必须与 `manifest.json` 一致。输出 `eol_cycles` 是预测圈数。推理包无需训练服务或 PyTorch，不包含 MC Dropout 区间。

运行 `python infer.py --benchmark` 可在目标主机上重新测量，也可追加 `cell.json`。在工作台导出时，单独的推理进程会用合成输入做相同测量。记录会话创建耗时，单电芯输入、算子内 2 线程，预热 8 次后测量 80 次推理的中位数和 P95。推理耗时不含读文件、信号预处理或会话创建。Linux 进程峰值常驻内存包含 Python、NumPy 和 ONNX Runtime，优先取 [VmHWM](https://man7.org/linux/man-pages/man5/proc_pid_status.5.html)，不可用时取 [ru_maxrss](https://man7.org/linux/man-pages/man2/getrusage.2.html) 的近似值。测量值与输入、主机和并发负载有关。

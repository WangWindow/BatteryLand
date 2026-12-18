# 计算与缓存

从 `src/compute/batteryland_compute/` 查找下面的实现。

| 任务 | 入口 |
| --- | --- |
| BatteryLife 读取与 Parquet 信号 | `data/batterylife.py`、`data/parquet.py`、`data/signals.py` |
| 信号质量、采样与增量容量 | `analysis/quality.py`、`analysis/sampling.py`、`analysis/incremental.py` |
| 模型输入与网络 | `data/features.py`、`models/cycle.py` |
| 训练与域诊断 | `training/eol.py`、`training/domains.py` |
| 联邦模拟 | `training/federated.py` |
| ONNX、推理与打包 | `export/edge.py`、`export/portable.py`、`export/inference.py`、`export/bundle.py` |

## 数据和运行时

`src/server/environments/` 管理解释器登记、功能关联和软件包操作，`src/server/runtime/environments.ts` 负责检查环境和生成计算命令。`environments/registry.json` 保存在本机计算目录。登记外部环境时保留虚拟环境入口。删除文件前会核对目录、标记和关联。包操作串行执行，相关任务运行或排队时保护已选解释器。

`src/compute/pyproject.toml` 同时提供界面推荐版本和安装器的直接依赖。`uv.lock` 用于开发依赖解析和交付一致性检查。用户环境按选择的直接依赖调用 `uv pip`，间接依赖按目标机器解析。读取环境需要 NumPy 和 Polars，ONNX 推理另需 ONNX 和 ONNX Runtime。训练使用用户选择的 [PyTorch CUDA 构建](https://docs.astral.sh/uv/guides/integration/pytorch/)。权重导入、联邦模拟、模型投影和导出各自检查附加依赖。计算进程只接收调度器分配的单张显卡。

服务通过绝对路径启动计算入口，移动软件目录无需搬动解释器。只读电芯文件由服务打开，计算进程通过标准输入接收文件句柄并校验内容摘要。Linux 用文件描述符路径核对身份，Windows 用规范路径、设备号和文件编号核对。计算进程在 Linux 使用资源限制和父进程退出信号，在 Windows 使用作业对象限制内存并监听服务与启动器的进程句柄。

`quality.numberPrefix` 最多保存观察窗口所覆盖的前 200 个原始循环编号。编号从不领先于记录序号时为空数组。旧索引缺少此字段时，重新检查或打开曲线即可补齐。划分和推理按版本内的 EOL 计算上限，提取特征时再次检查原始编号。

工作台将计算目录按持久目录隔离。信号缓存、训练特征、正式模型和原始数据有不同生命周期。改动特征提取时，请同时核对特征缓存键、输入契约与导出推理端的预处理，避免旧缓存复用到不兼容的实验。

## 并行与结果

`src/server/runs/queue.ts` 对训练、模型操作、域诊断和分析索引分配任务名额。`background.ts` 给索引批次分配读取进程。它在文件边界让出名额，已完成的报告可重用。交互式信号预览优先。记录并行行为时，同时查看 `workers`、`inFlight` 和 `reason`，可区分任务排队、内存限制和文件读取。

`src/server/experiments/plan.ts` 负责确定参与电芯、模型来源和评估组。`runs/inputs.ts` 在交给 Python 前移除测试标签，独立评估时移除整个评估组的标签。`results/outputs.ts` 会核对预测数量、顺序、训练轮次与应归档的检查点。训练权重评估使用归档的网络参数和标签缩放，推理时不更新权重。

## 参考

[Polars 的 Parquet 读取](https://docs.pola.rs/api/python/stable/reference/api/polars.scan_parquet.html) · [Flower 的 FedAvg](https://flower.ai/docs/framework/ref-api/flwr.serverapp.strategy.FedAvg.html) · [ONNX Runtime 量化说明](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html)

# 计算与实验

实验全部交给 deeplatform（子模块 `src/deeplatform`）：训练、评估、微调，以及 ONNX 的导出与检查都是它的任务。工作台自己的 Python 包 `batteryland_compute`（`src/compute/`）只做数据分析。

| 任务 | 入口 |
| --- | --- |
| BatteryLife 读取与 Parquet 信号 | `data/batterylife.py`、`data/parquet.py`、`data/signals.py` |
| 信号质量、采样与增量容量 | `analysis/quality.py`、`analysis/sampling.py`、`analysis/incremental.py` |
| 模型输入的曲线 | `data/features.py`，与 deeplatform 的充放电曲线构造相同 |
| 域诊断与研究的模型特征 | `analysis/domains.py`、`analysis/study_embeddings.py`，通过 `analysis/model_features.py` 使用 deeplatform 的模型类 |
| 实验 | `src/server/runs/platform.ts` 准备实验目录并启动 `main.py --experiment-dir` |

## 运行目录

运行目录就是 deeplatform 的实验目录。工作台写入 `config.yaml`（实验的 YAML 加上设备、数据目录和已有权重的绑定）、`data_split/`、`Life labels/` 和 `seen_unseen_labels/`，平台在同一个目录里写出 `train.log`、`status.json`、`metrics.jsonl`、`best_result.json` 和 `checkpoint/`。上传的组件写进 `components/`，由 `main.py --components` 在启动前注册。

数据库只保存运行的标识、所属实验、划分、队列状态和轮次进度。`src/server/runs/outcome.ts` 从实验目录读取指标、最佳轮次、预测、标签缩放和文件列表，并按文件的修改时间和大小缓存；模型库把有权重的运行列为可用权重，摘要取自 `checkpoint/model.safetensors`。电芯由平台按文件名在数据源目录的子目录中查找，不复制，也不建链接。划分 JSON 与平台的 `data_split` 文件相同：数据集名称和 `train`、`val`、`test` 三个文件名列表。

## 数据和运行时

`src/server/environments/` 管理解释器登记、功能关联和软件包操作，`src/server/runtime/environments.ts` 负责检查环境和生成计算命令。`environments/registry.json` 保存在本机计算目录。环境操作的输出写在 `environments/operations/<操作编号>.log`，只保留最近一次操作，重启后清除；写入之前去掉依赖源地址里的用户名和密码。登记外部环境时保留虚拟环境入口。删除文件前会核对目录、标记和关联。包操作串行执行，相关任务运行或排队时保护已选解释器。

`src/compute/pyproject.toml` 同时提供界面推荐版本和安装器的直接依赖。`uv.lock` 用于开发依赖解析和交付一致性检查。用户环境按选择的直接依赖调用 `uv pip`，间接依赖按目标机器解析。读取环境需要 NumPy 和 Polars。训练环境安装用户选择的 [PyTorch CUDA 构建](https://docs.astral.sh/uv/guides/integration/pytorch/)和 deeplatform 的全部直接依赖，检查环境时逐个核对，实验启动前缺少的依赖会被列出。

服务通过绝对路径启动计算入口，移动软件目录无需搬动解释器。只读电芯文件由服务打开，计算进程通过标准输入接收文件句柄并校验内容摘要。Linux 用文件描述符路径核对身份，Windows 用规范路径、设备号和文件编号核对。计算进程在 Linux 使用资源限制和父进程退出信号，在 Windows 使用作业对象限制内存并监听服务与启动器的进程句柄。模型特征提取的分析进程通过 `BATTERYLAND_PLATFORM` 找到 deeplatform，只导入它的模型类，不构建实验。

`quality.numberPrefix` 最多保存观察窗口所覆盖的前 200 个原始循环编号。编号从不领先于记录序号时为空数组。旧索引缺少此字段时，重新检查或打开曲线即可补全。划分和推理按版本内的 EOL 计算上限，提取特征时再次检查原始编号。

工作台将计算目录按持久目录隔离。信号缓存、域诊断的特征缓存和原始数据有不同生命周期。改动特征提取时，请同时核对缓存键与 deeplatform 的曲线构造。

## 并行与结果

`src/server/runs/queue.ts` 对实验、模型操作、域诊断和分析索引分配任务名额。`background.ts` 给索引批次分配读取进程。它在文件边界让出名额，已完成的报告可重用。交互式信号预览优先。记录并行行为时，同时查看 `workers`、`inFlight` 和 `reason`，可区分任务排队、内存限制和文件读取。

停止运行或停止服务时，工作台向平台进程发送 SIGTERM。平台把中断写进 `status.json`，随后工作台结束它的整个进程组（POSIX 上平台进程自成一个进程组），数据加载的子进程不会遗留；进程退出后输出流没有随即关闭时也不再等待。Windows 上只结束平台进程本身。

`src/server/experiments/plan.ts` 负责确定参与电芯、模型来源和评估组。`runs/platform.ts` 把它们写成平台的数据布局，按 `metrics.jsonl` 更新进度，结束后核对 `best_result.json` 覆盖了全部测试电芯。迁移对照的每个种子、样本量和方法是一个独立的平台实验。归档在打包时计算校验清单。

## 参考

[Polars 的 Parquet 读取](https://docs.pola.rs/api/python/stable/reference/api/polars.scan_parquet.html) · [ONNX Runtime 量化说明](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html)

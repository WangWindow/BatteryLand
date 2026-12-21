# 计算与实验

工作台在 TypeScript 服务中完成计划、调度和结果登记。需要读取电芯或执行模型计算时，按功能选择 Python 解释器。排查问题时，先区分服务生成的输入、计算进程的输出和界面读取的报告。

| 计算任务 | 实现入口 |
| --- | --- |
| 读取 BatteryLife 和 Parquet 信号 | `src/compute/data/` 下的 `batterylife.py`、`parquet.py` 和 `signals.py` |
| 信号质量、采样与增量容量 | `src/compute/analysis/` 下的 `quality.py`、`sampling.py` 和 `incremental.py` |
| 构造模型输入 | `data/features.py` 复用 DeepPlatform 的 `components/datafactory/curves.py`。训练和推理包从同一模块读取预处理规则 |
| 域诊断、特征提取与投影 | `analysis/domains.py`、`analysis/study_embeddings.py` 和 `analysis/model_features.py` |
| 训练、评估、微调、ONNX 导出 | 工作台准备实验目录，调用 `src/deeplatform/main.py` |
| 单机联邦模拟 | `src/compute/federation.py` 在 DeepPlatform 任务中使用 Flower |

数据工厂用 `preprocessing` 声明输入处理版本。运行记录与权重会保留这项声明。改变通道、采样或归一化规则时应更新版本，重新生成组件清单，并核对兼容性。

## 运行目录

`src/server/experiments/plan.ts` 确认参与电芯、权重来源和评估用途。`src/server/runs/platform.ts` 将计划写成 DeepPlatform 可执行的目录。一个实验有多项计算时，每项各用一个目录。

| 输入或输出 | 内容 |
| --- | --- |
| `config.yaml` | 本次执行的任务、设备、种子、数据路径和权重引用 |
| `data_split/` | 包含 `dataset`、`train`、`val`、`test` 的分组 JSON。原始 PKL 从数据源读取 |
| `Life labels/`、`seen_unseen_labels/` | 参与电芯的标签和标记 |
| `components/` | 按摘要固定的上传源码，联邦模拟还会写入 `federation.py` |
| `train.log`、`status.json`、`metrics.jsonl` | 进程输出、状态和轮次指标 |
| `best_result.json`、`checkpoint/` | 任务实际生成的预测与权重。只做评估不会产生新训练权重 |

声明了 `cache_dir` 的数据工厂使用计算目录中的 `jobs/<任务编号>/cache/`。调度器在任务结束时回收这些临时特征，归档只保留实验配置、结果和产物。

### 哪些字段会在执行前变化

- **评估**。只把 `mate.evaluation_role` 指定的成员交给评估任务。DeepPlatform 从 `test` 读取输入，因此即使选择验证组，实际分组文件也会把选定成员放进 `test`。要确认原始用途，查看实验配置和报告中的评估组。
- **迁移**。`src/contracts/compute/transfer.schema.json` 定义 `mate.transfer` 的字段、样本量和种子数约束。工作台按这些设置为每组准备训练名单和种子，再从执行配置中移除该段。直接预测使用 `BatteryLifeEvaluate`。从头训练使用 `BatteryLifeRun` 并移除 `mate.pretrain_path`。分阶段微调的从头训练对照使用全量微调阶段的组件。
- **联邦模拟**。工作台把客户端分配写入 `clients.json`，将执行任务设为 `BatteryLandFederation`。该任务继承 `BatteryLifeRun`，通过 Flower 的策略接口聚合。每轮全部客户端参与，按训练样本数加权。详见[联邦学习](../../usages/federation/index.md)。

聚合参数的约束和默认值在 `src/contracts/compute/flower.schema.json`。工作台按所选策略校验 `mate.federation.params`，把补全后的参数交给 `src/compute/federation.py`。例如 `FedOpt` 的 `sgd` 使用学习率和动量，`adagrad` 使用学习率和 `server_tau`。增加策略时，同步实现 Python 中的 Flower 调用。

### 从文件到结果页

SQLite 保存提交快照、配置、依赖、状态与事件。`src/server/runs/outcome.ts` 从运行目录读取指标、轮次、预测和文件列表，并利用文件修改时间和大小判断缓存是否可用。权重摘要来自 `checkpoint/model.safetensors`。

进度曲线使用配置中选用并实际报告的指标。验证器按文件名归并同一电芯的多个观测窗口，再把有标签的电芯交给指标组件。`best_result.json` 中的 `metric_aggregation` 记录统计方式，旧版多窗口记录缺少此字段时保留原来逐窗口计算的指标。当前 DeepPlatform 的任务报告只提供点预测。需要新增预测区间时，须同时定义计算输出、读取和展示规则，保留仅含点预测的历史报告。

## 数据和运行时

`src/server/environments/` 管理解释器登记、功能关联和软件包操作，`src/server/runtime/environments.ts` 负责检查环境和生成计算命令。`environments/registry.json` 保存在本机计算目录。环境操作的输出写在 `environments/operations/<操作编号>.log`，只保留最近一次操作，重启后清除。写入之前去掉依赖源地址里的用户名和密码。登记外部环境时保留虚拟环境入口。删除文件前会核对目录、标记和关联。包操作串行执行，相关任务运行或排队时保护已选解释器。

`src/compute/pyproject.toml` 同时提供界面推荐版本和安装器的直接依赖。`uv.lock` 用于开发依赖解析和交付一致性检查。用户环境按选择的直接依赖调用 `uv pip`，间接依赖按目标机器解析。读取环境需要 NumPy 和 Polars。训练环境安装用户选择的 [PyTorch CUDA 构建](https://docs.astral.sh/uv/guides/integration/pytorch/)和 DeepPlatform 的直接依赖，检查环境时逐个核对，实验启动前缺少的依赖会被列出。

服务通过绝对路径启动计算入口，移动软件目录无需搬动解释器。只读电芯文件由服务打开，计算进程通过标准输入接收文件句柄并校验内容摘要。Linux 用文件描述符路径核对身份，Windows 用规范路径、设备号和文件编号核对。计算进程在 Linux 使用资源限制和父进程退出信号，在 Windows 使用作业对象限制内存并监听服务与启动器的进程句柄。模型特征提取的分析进程通过 `BATTERYLAND_PLATFORM` 找到 deeplatform，只导入它的模型类，不构建实验。

`quality.numberPrefix` 最多保存观察窗口所覆盖的前 200 个原始循环编号。编号从不领先于记录序号时为空数组。旧索引缺少此字段时，重新检查或打开曲线即可补全。划分和推理按版本内的 EOL 计算上限，提取特征时再次检查原始编号。

工作台将计算目录按持久目录隔离。信号缓存、域诊断的特征缓存和原始数据有不同生命周期。改动特征提取时，请同时核对缓存键与 deeplatform 的曲线构造。

## 并行与结果

`src/server/runs/queue.ts` 为实验、模型操作、域诊断和分析索引分配任务名额。`background.ts` 为索引批次分配读取进程。批次在文件边界让出名额，已完成的报告可复用。查看 `workers`、`inFlight` 和 `reason` 可区分队列等待、内存限制和正在读取的文件。

工作台通过 `metrics.jsonl` 更新进度。进程结束时，服务核对当前任务预期的预测结果，打包下载时再生成校验清单。没有测试组的训练可以只保留检查点和训练记录。

停止服务会中断未完成的任务，重启后不会重放。需要继续时，主实验复用配置新建，失败或中断的可选对照从原微调结果重试。排查中断可查看[任务与日志](../../usages/runs/logs/index.md)。

## 参考

[Polars 的 Parquet 读取](https://docs.pola.rs/api/python/stable/reference/api/polars.scan_parquet.html) · [ONNX Runtime 量化说明](https://onnxruntime.ai/docs/performance/model-optimizations/quantization.html)

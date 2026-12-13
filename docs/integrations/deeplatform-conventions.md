# 与 DeepPlatform 的协作规范（草案）

状态：草案，供 BatteryLand 与 DeepPlatform 作者讨论。每条规范写明它解决的问题、建议的做法和一个例子。标「平台侧」的段落说明 BatteryLand 这边已经做到或准备怎么做。

背景：BatteryLand 通过一个适配层使用 DeepPlatform。后端只调用固定的接口，DeepPlatform 的变化只影响 `src/batteryland/providers/deeplatform/` 这一个插件。下面这些规范的目标是让 DeepPlatform 的新功能可以按约定直接接入，不必每次在平台里另写适配。

## 一、通用规范

### 1. 任务自描述

**问题**：一个任务需要哪些组件（例如 LPFT 需要 `optimizer_LP`、`scheduler_LP` 等 6 个有固定名字的组件）、是否需要预训练权重、产出哪些文件，现在只写在任务代码里。平台只能自己维护一张任务表，DeepPlatform 每加一种任务，平台就要补一条。

**建议**：每个任务类声明自己的需求，并可通过注册表读取：

```python
@R.task.register
class BatteryLifeFinetune(Task):
    requires_checkpoint = True                 # 读取 context.pretrain_path
    kind = "finetune"                          # train / finetune / evaluate
    params = {"lr": {"default": 1e-4, "type": "float"}}
    components = {                             # 任务按名字取用的组件
        "optimizer": {"domain": "optimizers", "default": "adamBuilder"},
        "scheduler": {"domain": "schedulers", "default": "oneCycleLRBuilder"},
    }
    outputs = ["metrics.jsonl", "best_result.json", "checkpoint/"]
```

**平台侧**：适配层从 `tasks()` 读取任务能力，为实验 YAML 编辑器提供任务候选与校验提示；保存前仍以服务端校验为准。部分任务需求目前仍由平台维护，并有一条检查：任务代码里只要出现 `context.pretrain_path`，该任务就必须声明需要权重，否则测试失败。

### 2. 配置约束只来自一个来源

**问题**：配置的写法（有哪些组件域、每个域允许哪些键、必填的构造参数）如果靠文档描述，很快会和代码不一致。

**建议**：`core.config.json_schema.get_json_schema()` 保持为唯一来源，任务自描述（第 1 条）也放进这份约束；接口名和返回结构保持稳定，变更时在变更说明里写明。

**平台侧**：平台在训练环境里调用它生成约束（包含用户上传的组件），不读取仓库里的静态文件。

### 3. 产物约定

**问题**：平台要知道训练结束后去哪里取指标和权重。最近 `save_stopping_checkpoint` 会在训练结束后重写 `best_result.json`，最佳轮次的含义因此变了，平台只能靠回放训练记录来找出真正的最佳轮次。

**建议**：
- 固定以下产物名称和含义：每轮指标 `metrics.jsonl`；`best_result.json` 表示「按验证指标选出的最佳轮次」，并在文件里写明选取规则（`selection_rule`，如 `min val_mape`）；权重目录 `checkpoint/` 内含 `model.safetensors`、`label_scaler`、`life_class_scaler`。
- 需要另存最后一轮的模型时，用不同的文件名（例如 `final_result.json`、`checkpoint/final.safetensors`），不要覆盖 `best_result.json`。

### 4. 数据工厂约定

**问题**：数据工厂如果写死数据路径或只认仓库内置的划分，换一台机器或用平台划分时就跑不起来。平台目前通过运行时种子让 `BatteryLifeDatasetFactory` 和 `BatteryLifeXQDateset` 接受平台传入的划分文件，并让 XQ 不再写死原始数据根目录。

**建议**：
- 构造参数接受 `root_path`（数据根目录）和可选的 `split_file`（划分文件：`dataset`、`train`、`val`、`test` 四个键，成员为文件名）；给了 `split_file` 就以它为准，没给时沿用内置划分。
- 不在模块里写死绝对路径；缓存目录通过参数传入。
- 训练集、验证集、测试集成员的寻址方式统一用文件名。

**平台侧**：平台为每个实验准备数据目录和划分文件，并在校验时检查配置里的数据集划分与划分文件一致。

### 5. 组件能被通用工具使用

**问题**：模型的 ONNX 导出、模型与权重的匹配检查，如果每个模型各写一套，新模型来了就要再适配一次。

**建议**：
- 组件可以只靠配置里的构造参数创建。
- 模型 `forward` 的输入是数据工厂 batch 开头的若干张量（按位置对应），输出是每个样本一个值；需要开关的参数带默认值。
- 任务在调用模型之前不做额外的数据变换（现有的任务只做类型转换）。

**平台侧**：导出时平台重建实验自己的数据管道，取一个真实 batch，按上述约定自动对应输入，并在两个 batch 大小上用 ONNX Runtime 核对结果。CPMLP、CPTransformer、THCBatteryV2_6 都已按这种方式导出。

### 6. 版本与变更纪律

**问题**：现在只能靠读提交记录来判断哪些接口变了。

**建议**：
- 破坏性变更（构造参数、注册名、产物文件名、配置键）时更新版本号，并在变更说明里列出受影响的组件或任务。
- 保留注册名（类型名）的拼写不变；需要改名时保留旧名的别名至少一个版本。

**平台侧**：平台按文件内容校验 DeepPlatform 的版本（清单记录 115 个依赖文件的哈希），并在适配层里集中处理差异。

## 二、联邦学习相关规范

参考实现：`Federal-Plugin-for-SoH-Model`（单机模拟，算法 FedAvg、FedProx、FedOpt、SCAFFOLD，另有集中式基线）。它依赖的底层仓库接口与 DeepPlatform 不同，不能直接运行，需要按下面的方式接入。

发给 DeepPlatform 作者的完整需求见[原生联邦学习任务需求](deeplatform-federated-request.md)；本节是它背后的通用规则。

### 7. 算法注册表与统一的策略接口

**问题**：参考实现为每种算法复制了一份训练流程，本地训练写死为 Adam 和加权均方误差。

**建议**：注册一个算法注册表（例如 `R.algo`）。每种算法只实现五个操作，训练循环、数据、模型、日志、检查点由框架统一负责：

| 操作 | 输入 | 输出 |
|---|---|---|
| `initialize` | 全局模型参数、客户端列表、配置 | 算法状态 |
| `client_update` | 客户端数据、全局模型参数、算法状态、配置 | 更新量、样本数、本地指标、状态增量 |
| `aggregate` | 各客户端的更新、算法状态、配置 | 新的全局模型参数、新状态 |
| `evaluate` | 全局模型参数、数据集、配置 | 指标 |
| `save_state` / `load_state` | — | 可续跑的状态 |

**平台侧**：`batteryland_federated/contract.py` 定义 `ClientStrategy` 和 `ServerStrategy` 两个接口，`strategies/` 里每种算法的服务端和客户端半边在同一文件实现，`registry.py` 登记名称、参数 Schema 和成对工厂。DeepPlatform 只负责本地训练和 runner；聚合由同仓服务端执行。

### 8. 按轮次的指标格式

**问题**：现有的指标记录以 epoch 为单位，只有 `train`、`validation`、`test` 三个阶段，表达不了「轮次」和「客户端」。

**建议**：联邦任务每轮写一条记录，带 `round` 字段，并允许可选的 `clients` 字段保存各客户端的指标；选取最佳轮次的规则同样写进结果（见第 3 条）。

### 9. 数据集可以按文件名取子集

**问题**：参考实现用样本序号划分客户端。DeepPlatform 的划分按文件名，客户端子集如果靠序号，数据顺序一变就对不上。

**建议**：数据工厂提供按文件名列表取子集的方式（不重新加载整个数据集），并能返回每个样本对应的文件名。

### 10. 可续跑的状态

**问题**：断点续跑时除了权重，还要恢复服务器端的优化器状态（FedOpt）和控制变量（SCAFFOLD）。检查点目前只保存权重和 scaler。

**建议**：检查点允许带一个可选的状态对象（算法状态、随机数状态、当前轮次），并在任务自描述里声明。

### 11. 带分组的划分格式

**问题**：现有划分固定为训练、验证、测试三部分。联邦学习需要「多个客户端训练集加一个共用测试集」。

**建议**：划分文件支持命名的分组（例如 `clients.<名称>`）和共用的 `val`、`test`；校验规则接受这种结构。

**平台侧**：平台不再保存「联邦划分」。每个客户端加入房间时自己选择一个数据集划分，平台按普通运行的方式把它暂存成该客户端私有的 `split.json` 和绑定好的 `config.yaml`；加入请求里只记数据集划分的名称/版本引用，服务端只知道客户端名称。

### 12. 联邦任务作为一种任务类型

**建议**：联邦训练是一个任务（例如 `BatteryLifeFederated`），并按第 1 条自描述：需要初始权重（可选）；任务本身不带参数。聚合策略、轮数、每轮本地训练轮数和预期客户端数写在实验文档的 `batteryland.federated` 里，由服务端在创建房间时执行；每个客户端加入时自己选择数据集划分。这样校验、调度、权重管理和导出都可以沿用普通训练的做法。

**平台侧（当前实现）**：`task.params` 为空；`batteryland.split` 在联邦任务上会被拒绝；每个客户端进程用 `federated.json` 契约和平台暂存的划分文件训练。

## 三、待讨论

1. 第 1 条任务自描述的字段是否够用，是否应该放进 JSON Schema（第 2 条）。
2. `best_result.json` 的含义：维持「最佳轮次」，还是改名区分「最后一轮」。
3. 算法注册表由谁维护：当前在 `batteryland_federated/strategies/registry.py`，四种算法都已有服务端和客户端半边。
4. 联邦学习的范围：只做单机/本机客户端演示，不做加密聚合和差分隐私。
5. 版本号与变更说明的形式。

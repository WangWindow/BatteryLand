# 给 DeepPlatform 的需求：原生联邦学习任务

> 状态说明（临时）：联邦学习已改为客户端/服务端分离。本仓库是客户端，服务端放在独立的
> `BatteryLand-server` 项目；独立项目取代了本文“在插件里新增一个进程内联邦任务”的请求。
> 在服务端项目替换进程内 runner 之前，本文保留作为背景，最终由服务端项目落地后统一处理。

状态：需求说明，可直接发给 DeepPlatform 作者。通用的协作规则见[协作规范](deeplatform-conventions.md)，本文只讲联邦学习这一项要做什么、做到什么程度算完成。

一句话目标：请 DeepPlatform 原生提供一个联邦训练任务 `BatteryLifeFederated` 和四种联邦算法，让平台可以删掉自己临时写在插件里的等价实现。

## 1. 背景：平台现在是怎么做的

BatteryLand 已经能跑联邦实验，但训练部分是平台插件临时顶替的：

- **任务类**：平台插件在运行时把一个 `BatteryLifeFederated` 任务类强行注册进 `R.task`，它继承 `task.batteryLife_run.BatteryLifeRun`，并且不走 `main.py`，而是启动插件自带的运行器再调用 `Frame.run_prepared`。
- **算法**：FedAvg、FedProx、FedOpt（Adam / 动量 SGD / Yogi / Adagrad 服务器优化器）、SCAFFOLD 都在平台插件里实现。
- **数据工厂**：DeepPlatform 自带的 `BatteryLifeDatasetFactory` 不接受平台划分，也不支持多个工厂共用同一份标准化参数。平台通过「运行时种子」在运行时目录里替换了这个组件的注册，才让每个客户端能用自己的划分文件、并共用验证集和测试集的标准化参数。
- **校验**：平台在结构校验进程里做同样的强行注册，`Frame.check` 才认得这个任务。

这些都依赖 DeepPlatform 的内部结构（任务基类的私有行为、注册表的内部存储），DeepPlatform 一升级就可能失效。所以希望由 DeepPlatform 原生提供。

平台侧已经做好并且会继续负责的部分，**不需要 DeepPlatform 做**：联邦划分的生成、存储和界面；实验的创建、校验凭据、提交和调度；为每个客户端准备划分文件；结果收集、权重登记、进度和界面。

## 2. 目标与非目标

**目标**

1. `R.task` 里有原生的 `BatteryLifeFederated`，能通过 `main.py --experiment-dir <目录>` 直接运行，不需要平台在进程内注册任何东西。
2. `Frame.check` 能校验联邦任务的配置，`core.config.json_schema.get_json_schema()` 的输出里包含它的任务参数。
3. 四种算法在 DeepPlatform 的算法注册表里，每种算法的参数有可读取的声明。
4. 数据工厂原生支持平台划分和共享的标准化参数。

**非目标**：多机通信、真实的分布式客户端、加密聚合、差分隐私、客户端抽样和掉线处理。只做单机模拟。

## 3. 需求

### R1. 任务 `BatteryLifeFederated`

- **注册名**：`BatteryLifeFederated`（保持拼写不变）。
- **构造**：和现有任务一致，`(context, hook_manager)`，外加三个来自配置 `task.params` 的关键字参数：`strategy`（对象）、`rounds`（正整数）、`local_epochs`（正整数）。`Frame.check` 会把 `task.params` 绑定到构造参数，多余或缺失的参数应当报错。
- **输入**：实验目录下由平台写好的 `federated.json`（字段见第 4 节）。它描述客户端、每个客户端的划分文件、共用的验证和测试划分、可选的初始权重和选取规则。平台不把客户端划分写进 `config.yaml`，因为那是机器相关的路径。
- **每轮的行为**：
  1. 每个客户端从当前全局模型开始，用配置里的 `model`、`optimizers`、`schedulers`、`loss` 训练 `local_epochs` 遍。每个客户端用自己的数据工厂（由配置里的 `datafactory` 构造参数加上该客户端的 `split_file`），优化器和调度器为每个客户端、每一轮重新创建。
  2. 服务器按所选算法聚合成新的全局模型。
  3. 用配置里的 `metric`、`validate` 在共用的验证集和测试集上评估全局模型。
  4. 写一条指标记录（见第 4 节），`epoch` 字段等于轮次。平台用这个字段画按轮次的曲线并计算进度，请保持。
  5. 记录验证集 MAPE 最低的轮次为最佳轮次，更新 `best_result.json` 和 `checkpoint/best/`；每一轮都更新 `checkpoint/last/`。
- **标准化参数**：标签和寿命类别的标准化参数在开始时确定一次，所有客户端、所有轮次、验证集和测试集共用。建议在所有客户端训练成员的并集上拟合。
- **可选的初始权重**：`federated.json` 的 `initial_weights` 非空时，第一轮从这份权重开始；为空时随机初始化。权重文件可能是 `.safetensors`、`.pth`、`.pt`，按 `state_dict` 严格加载。
- **中断**：SIGTERM 和 SIGINT 的行为和普通训练一致，`status.json` 记为 interrupted。
- **`mate.epochs`**：平台现在会在提交时把 `mate.epochs` 改成 `local_epochs`，因为学习率调度组件通过 `@epochs` 读取训练轮数。如果联邦任务能直接用 `local_epochs` 构造调度器，平台就不需要改这个值；两种做法选一种，请在回复里说明。

### R2. 算法注册表与策略接口

- 提供一个算法注册表（例如 `R.algo`），每种算法实现五个操作：

| 操作 | 输入 | 输出 |
|---|---|---|
| `initialize` | 全局模型参数、客户端列表、配置 | 算法状态 |
| `client_update` | 客户端数据、全局模型参数、算法状态、配置 | 更新量、样本数、本地指标、状态增量 |
| `aggregate` | 各客户端的更新、算法状态、配置 | 新的全局模型参数、新状态 |
| `evaluate` | 全局模型参数、数据集、配置 | 指标 |
| `save_state` / `load_state` | — | 可续跑的状态 |

- 接口必须允许三类干预，否则下面的算法做不了：在本地训练的每一步调整损失（FedProx 的近端项、SCAFFOLD 的控制变量修正）；在服务器端保存状态（FedOpt 的优化器缓冲）；每个客户端返回自己的状态（SCAFFOLD 的控制变量）。
- 训练循环、数据、模型、设备、日志和检查点由框架负责，算法只做计算。
- **算法和参数名**（平台界面已经按这些名字生成了表单，请沿用）：

| 算法 | 参数 | 默认值 |
|---|---|---|
| `fedavg` | 无 | — |
| `fedprox` | `mu`（必填，≥ 0） | — |
| `fedopt` | `server_optimizer`（`adam` / `sgd` / `yogi` / `adagrad`）、`server_lr`、`server_beta1`、`server_beta2`、`server_tau` | `yogi`、0.01、0.9、0.99、0.01 |
| `scaffold` | `scaffold_server_lr` | 1.0 |

- 每种算法的参数需要能从注册表读取出 JSON Schema（类型、范围、必填、默认值），平台据此渲染表单并在提交前校验。算法状态必须能完整地 `save_state` / `load_state` 往返，为以后的断点续跑留出可能。

### R3. 数据工厂

- `BatteryLifeDatasetFactory` 的构造参数原生接受可选的 `split_file`：一个 JSON 文件，含 `dataset`、`train`、`val`、`test` 四个键，成员是文件名。给了就以它为准，没给时沿用内置划分。
- `get_dataset_loader` 接受可选的 `label_scaler` 和 `life_class_scaler`，传入时直接使用，不再自己拟合，这样多个工厂可以共用同一份参数。
- 构造参数接受数据根目录 `root_path`，不在模块里写死绝对路径。
- 平台不再需要在运行时目录里替换这个组件的注册。

### R4. 任务自描述

任务类声明自己的需求，并可通过注册表读取：

- `kind = "federated"`；
- 权重是**可选**的：读取 `context.pretrain_path`（或 `federated.json` 里的初始权重），但没有权重也能运行；
- 任务参数的 JSON Schema：`strategy`（含 `name` 的枚举和它自己的参数）、`rounds`、`local_epochs`；
- 产出的文件列表。

平台会用这些声明替代自己维护的任务表。

### R5. 配置约束

`get_json_schema()` 的输出里要包含联邦任务的 `task.params`，并且 `Frame.check` 对它的校验结果和运行时一致：未知的算法、越界的参数、非正整数的轮数都应当在校验阶段被拒绝，而不是等到运行时。

## 4. 文件契约

**平台写入实验目录：**

```yaml
# config.yaml：和普通训练相同的结构
task:
  type: BatteryLifeFederated
  params:
    strategy: {name: fedprox, parameters: {mu: 0.1}}
    rounds: 20
    local_epochs: 1
mate: {seed: 42, device: auto, experiment: demo, epochs: 1, lr: 0.0001}
datafactory: {type: BatteryLifeDatasetFactory, params: {dataset: <划分名>, ...}}
model: {...}
optimizers: {...}
schedulers: {...}
loss: {...}
metric: [...]
validate: {...}
```

```json
// federated.json（版本 1）
{
  "version": 1,
  "strategy": {"name": "fedprox", "parameters": {"mu": 0.1}},
  "rounds": 20,
  "local_epochs": 1,
  "clients": [{"name": "client-1", "split_file": "/abs/client-1.json"}],
  "val": "/abs/val.json",
  "test": "/abs/test.json",
  "initial_weights": null,
  "selection": {"stage": "validation", "metric": "mape", "direction": "lowest"}
}
```

算法、轮数和本地轮数以 `config.yaml` 的 `task.params` 为准。`federated.json` 里的 `strategy`、`rounds`、`local_epochs` 是平台现在为了互相核对而重复写入的，任务可以读取并核对，也可以忽略；任务必须读取的是 `clients`、`val`、`test`、`initial_weights` 和 `selection`。

每个划分文件是 DeepPlatform 的划分格式（`dataset`、`train`、`val`、`test`，成员为文件名）；客户端文件的 `train` 是该客户端的训练成员，`val`、`test` 与共用的相同。

**任务写出：**

| 文件 | 内容 |
|---|---|
| `metrics.jsonl` | 每轮一行：`{"epoch": <轮次>, "train": {"loss": ...}, "validation": {...}, "test": {...}}`，和普通训练相同 |
| `best_result.json` | 和普通训练相同，另加 `"selection_rule": "lowest_validation_mape"` |
| `checkpoint/best/` | `model.safetensors`、`label_scaler`、`life_class_scaler` |
| `checkpoint/last/` | 同上，最后一轮的全局模型 |
| `federated_clients.json` | 最佳轮次和最后一轮的各客户端指标：`{"selection_rule", "best_round", "last_round", "rounds": {"best": {"round", "clients": [{"name", "samples", "train": {"loss"}, "evaluation": {"mape", "acc15", "rmse"}}]}, "last": {...}}}` |
| `status.json`、`train.log` | 由框架照常写出 |

平台从 `checkpoint/best/` 和 `checkpoint/last/` 各登记一个权重包。如果 DeepPlatform 希望采用别的目录名，请提出，平台可以改；但「最佳轮次」和「最后一轮」必须是两个能分别取到的目录。

## 5. 验收标准

以下都通过即算完成：

1. `R.task.get("BatteryLifeFederated")` 存在，组件目录和配置约束里都能看到它。
2. `Frame.check` 能校验一份联邦配置，不需要平台做任何进程内注册；非法的参数（未知算法、`mu` 为负、`rounds` 为 0）在校验阶段被拒绝。
3. 用 `main.py --experiment-dir` 运行一个最小实验：两个客户端、两轮、每轮一个本地 epoch，CALCE 数据，最小的模型。运行成功，`status.json` 为 completed。
4. 产出的文件和第 4 节一致：`metrics.jsonl` 两行且 `epoch` 为 1、2；`best_result.json` 的轮次等于验证集 MAPE 最低的轮次；两个权重目录各有三个文件；`federated_clients.json` 含最佳和最后一轮、各两个客户端。
5. 换用 `fedavg`、`fedopt`、`scaffold` 各跑一次同样的最小实验，都成功。
6. 普通训练、微调、评估、LPFT 的行为不变。

平台这边有对应的真实运行验收测试，DeepPlatform 交付后平台会运行它。

## 6. 交付与版本

- 更新子模块后，平台会重新生成内容清单并提交；`--check` 和 `doctor` 按清单校验。
- 构造参数、注册名、产物文件名、配置键如有破坏性变更，请更新版本号并在变更说明里列出受影响的组件或任务；注册名需要改名时保留旧名的别名至少一个版本。
- 交付后平台会删除插件里的强行注册、自带运行器和数据工厂替换，只保留为实验目录准备划分文件和 `federated.json` 的部分。

## 7. 需要一起确定的问题

1. **轮次字段**：平台现在用 `epoch` 表示轮次。协作规范第 8 条建议另加 `round` 字段。二选一，或者两者都写。
2. **权重目录**：平台用 `checkpoint/best/` 和 `checkpoint/last/`；协作规范第 3 条写的是 `checkpoint/` 加 `checkpoint/final.safetensors`。以哪个为准。
3. **`mate.epochs`**：见 R1 末尾。
4. **SCAFFOLD 的学习率**：控制变量的更新需要每一步实际的学习率。平台现在用配置里的名义学习率，而调度器会改变实际步长，结果是近似的。框架能否把调度器的实际步长提供给算法。
5. **断点续跑**：本次不做，但请让算法状态可以随检查点保存（协作规范第 10 条）。

## 附：可以直接发送的说明

> BatteryLand 平台已经能用插件临时实现跑联邦实验（FedAvg、FedProx、FedOpt、SCAFFOLD，单机模拟）。为了让它成为 DeepPlatform 的原生能力、不再依赖平台在运行时强行注册任务和替换数据工厂，请按附件《给 DeepPlatform 的需求：原生联邦学习任务》实现：注册 `BatteryLifeFederated` 任务（读取实验目录下的 `federated.json`，每轮一条指标、`epoch` 为轮次，产出最佳和最后一轮两个权重目录），算法注册表和五种算法的参数声明，数据工厂支持 `split_file` 和共享的标准化参数，以及任务的自我描述。文末列了五个需要你一起确定的问题，其余细节以文档为准，有不同意的地方直接在文档上批注。

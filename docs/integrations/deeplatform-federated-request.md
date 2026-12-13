# 给 DeepPlatform 的需求：原生联邦学习任务

> 状态说明：联邦学习已经收进本仓库一个项目，客户端和服务端都在
> `src/batteryland_federated/`，平台直接管理服务端进程；不再有独立的服务端项目，也不再有
> 进程内单机模拟。本文保留为给 DeepPlatform 的接入需求：平台插件目前仍通过运行时种子注册
> `BatteryLifeFederated` 客户端任务并替换数据工厂，希望由 DeepPlatform 原生提供这些能力。

状态：需求说明，可直接发给 DeepPlatform 作者。通用的协作规则见[协作规范](deeplatform-conventions.md)，本文只讲联邦学习这一项要做什么、做到什么程度算完成。

一句话目标：请 DeepPlatform 原生提供一个联邦训练的**客户端任务** `BatteryLifeFederated`，让平台可以删掉自己临时写在插件里的任务类和数据工厂替换；轮次调度、聚合和结果由同仓库的联邦服务端负责。

## 1. 背景：平台现在是怎么做的

- **任务类**：平台插件在运行时把 `BatteryLifeFederated` 注册进 `R.task`。它继承
  `task.batteryLife_run.BatteryLifeRun`，不走 `main.py` 的服务端轮循环，而是由 runner 的客户端模式
  在 `Frame.run_prepared` 里启动：读自己的 `federated.json` 契约，加入房间，领任务、训练、上传。
- **算法**：FedAvg、FedProx、FedOpt（Adam / 动量 SGD / Yogi / Adagrad 服务器优化器）和
  SCAFFOLD 在 `batteryland_federated/strategies/` 里，每种算法同时有客户端半边和服务端半边。
  服务端聚合不需要 DeepPlatform 实现；客户端只需要本地训练入口。
- **数据工厂**：DeepPlatform 的 `BatteryLifeDatasetFactory` 还不接受平台划分。平台通过运行时种子
  用同名子类替换注册，让工厂接受 `split_file`，并为 XQ 去掉写死的原始数据根目录。
- **校验**：平台在结构校验进程里做同样的注册，`Frame.check` 才认得这个任务。

这些适配依赖 DeepPlatform 的内部结构（任务基类的私有行为、注册表内部存储），DeepPlatform 一升级
就可能失效。所以希望由 DeepPlatform 原生提供。

平台侧已经做好并且会继续负责、**不需要 DeepPlatform 做**：实验的创建、校验凭据、提交和调度；
每个客户端加入时选择自己的数据集划分，平台暂存该客户端的划分文件和私有运行目录（加入请求里
只记数据集划分的名称/版本引用）；联邦服务端（房间、加入密钥、轮次、聚合、评估、结果文件）；结果
收集、权重登记、进度和界面。平台不再生成或保存「联邦划分」，一个联邦实验也不绑定数据集划分。

## 2. 目标与非目标

**目标**

1. `R.task` 里有原生的 `BatteryLifeFederated`，能通过 `main.py --experiment-dir <目录>` 以
   单个客户端身份运行，不需要平台在运行时注册。
2. `Frame.check` 能校验联邦任务配置：`task.params` 必须为空，房间设置不从任务参数读取。
3. 数据工厂原生支持平台 `split_file`、`root_path` 和复用标签 scaler。
4. 客户端任务能读取自己目录下的 `federated.json` 契约，并把每轮结果交给平台 runner。

**非目标**：多机通信、房间和聚合、服务端策略、加密聚合、差分隐私、客户端抽样和掉线处理。
这些都已有实现或不在本需求内。

## 3. 需求

### R1. 任务 `BatteryLifeFederated`

- **注册名**：`BatteryLifeFederated`（保持拼写不变）。
- **构造**：和现有任务一致，`(context, hook_manager)`。**没有 `task.params`**：策略、轮数、
  `local_epochs` 和预期客户端数写在实验文档的 `batteryland.federated` 里，由平台创建房间时执行；
  `expected_clients` 至少 2。
- **输入**：客户端运行目录由平台准备好：
  - `config.yaml`：和普通训练相同的结构，`task.type = BatteryLifeFederated`；`datafactory.params`
    已绑定该客户端私有的 `split.json`，`root_path` 指向暂存数据根目录，`mate.epochs` 等于
    服务端下发的 `local_epochs`。
  - `split.json`：`dataset`、`train`、`val`、`test` 四个键，成员是文件名。
  - `federated.json` v1 客户端契约：`{"version": 1, "client": {"name": "<名称>", "split_file": "<绝对路径>"}}`。
  - `federated-join.json`：加入请求，平台写完后由房间控制进程读取；任务本身不需要解析它。
- **每轮的行为**：
  1. 从服务端取回本轮全局模型。
  2. 在自己的验证和测试列表上评估该模型，指标名 `val_<name>` / `test_<name>`；配置没有
     `validate` 组件时不产生评估指标。
  3. 从全局参数开始，用配置里的 `model`、`optimizers`、`schedulers`、`loss` 训练
     `local_epochs` 遍。
  4. 上传参数、样本数和指标 `{loss, val_*, test_*}`。
  5. 房间完成后取回最终模型并再评估一次；这一步失败不算会话失败。
- **标准化参数**：每个客户端在自己的训练集上拟合标签 scaler，验证和测试 loader 复用同一组
  scaler。服务端和其他客户端不共享数据。
- **初始权重**：由平台在创建房间时写入初始模型；客户端的 `federated.json` 契约不携带。
- **中断**：SIGTERM 和 SIGINT 的行为和普通训练一致，`status.json` 记为 interrupted。
- **`mate.epochs`**：平台在准备运行目录时把它设为服务端下发的 `local_epochs`，因为学习率调度组件通过
  `@epochs` 读取训练轮数。
- **本地摘要**：任务结束时在运行目录写 `federated-client.json`，含客户端名称、房间 id、状态、
  已接受轮次的样本数/指标/耗时和最终评估；即使房间失败也要写。

### R2. 本地训练与策略接口

平台已经提供两个接口，客户端只需要接上本地训练：

| 接口 | 操作 | 说明 |
|---|---|---|
| `ClientStrategy` | `start` | 从服务端下发的上下文和全局参数生成本轮的 `LocalObjective`（FedProx、SCAFFOLD 用）和记账状态。 |
| `ClientStrategy` | `finish` | 把本地训练结果变成 `ClientUpdate`（参数、样本数、指标、客户端状态）。 |
| `ServerStrategy` | `initialize` / `client_context` / `aggregate` / `save_state` / `load_state` | 由同仓库服务端使用，DeepPlatform 不需要实现。 |

- 训练循环、数据、模型、设备、日志和检查点由框架负责；算法只调整损失和生成更新。
- 策略名称和参数（界面已按这些名字生成补全和校验）：`fedavg`（无参数）、`fedprox`
  （`mu` ≥ 0，必填）、`fedopt`（`server_optimizer`、`server_lr`、`server_beta1`、`server_beta2`、
  `server_tau`）、`scaffold`（`scaffold_server_lr`）。这些定义已经在
  `batteryland_federated/strategies/registry.py`，DeepPlatform 不需要再维护一份。

### R3. 数据工厂

- `BatteryLifeDatasetFactory` 的构造参数原生接受可选的 `split_file`：一个 JSON 文件，含
  `dataset`、`train`、`val`、`test` 四个键，成员是文件名。给了就以它为准，没给时沿用内置划分。
- `get_dataset_loader` 接受可选的 `label_scaler` 和 `life_class_scaler`，传入时直接使用，不再
  自己拟合；客户端用它让验证和测试复用训练集的 scaler。
- 构造参数接受数据根目录 `root_path`，不在模块里写死绝对路径。
- 平台不再需要在运行时目录里替换这个组件的注册。

### R4. 任务自描述

任务类声明自己的需求，并可通过注册表读取：

- `kind = "federated"`；
- 权重是**可选**的：任务不要求 `context.pretrain_path`；绑定初始模型时由服务端房间计划处理，
  没有权重也能运行；
- 任务参数 JSON Schema 是空对象（`additionalProperties: false`），任何 `task.params` 键在
  校验阶段被拒绝；
- 产物：`federated-client.json`，以及框架照常写出的 `status.json` 和训练日志。

平台会用这些声明替代自己维护的任务表。

### R5. 配置约束

`get_json_schema()` 的输出里要包含联邦任务，并且 `Frame.check` 的校验结果和运行时一致：
`task.params` 非空、未知任务参数都应当在校验阶段被拒绝。`batteryland.federated` 和
`batteryland.split` 的规则由平台 envelope 校验负责，DeepPlatform 不需要解析。

## 4. 文件契约

**平台写入客户端运行目录：**

```yaml
# config.yaml：和普通训练相同的结构
task:
  type: BatteryLifeFederated
mate: {seed: 42, device: auto, experiment: demo, epochs: 1, lr: 0.0001}
datafactory:
  type: BatteryLifeDatasetFactory
  params: {dataset: <数据集划分名>, root_path: <暂存根>, split_file: <私有 split.json>, ...}
model: {...}
optimizers: {...}
schedulers: {...}
loss: {...}
metric: [...]
validate: {...}       # 可选；没有时客户端不评估
```

```json
// federated.json（版本 1，客户端契约）
{
  "version": 1,
  "client": {"name": "client-1", "split_file": "/abs/client-1/split.json"}
}
```

**任务写出：**

| 文件 | 内容 |
|---|---|
| `federated-client.json` | `{"client", "room", "status", "best_round", "rounds_trained", "failure", "detail", "rounds": [{"round", "samples", "metrics", "seconds"}], "final": {"round", "metrics"} \| null}` |
| `status.json`、训练日志 | 由框架照常写出，平台执行器照常读取 |

`metrics.jsonl`、`best_result.json`、`federated_clients.json` 和最后的权重由**平台房间控制器**
根据服务端结果写进实验目录，不由单个客户端任务写。

## 5. 验收标准

以下都通过即算完成：

1. `R.task.get("BatteryLifeFederated")` 存在，组件目录和配置约束里都能看到它。
2. `Frame.check` 能校验联邦配置，`task.params` 为空；写任何参数在校验阶段被拒绝。
3. 用 `main.py --experiment-dir` 运行一个最小客户端：平台起服务端、建房间，一个客户端加入、
   两轮、每轮一个本地 epoch，`status.json` 为 completed，`federated-client.json` 有两轮记录。
4. 两个客户端各用自己的数据集划分加入同一房间，服务端完成两轮并留下最后一轮权重；
   平台结果文件以 `selection_rule: last_round` 标明结果，不伪装验证最佳。
5. 换用 `fedavg`、`fedprox`、`fedopt`、`scaffold` 各跑一次同样的最小实验，都成功。
6. 普通训练、微调、评估、LPFT 的行为不变。

平台这边有对应的真实运行验收测试，DeepPlatform 交付后平台会运行它。

## 6. 交付与版本

- 更新子模块后，平台会重新生成内容清单并提交；`--check` 和 `doctor` 按清单校验。
- 构造参数、注册名、产物文件名、配置键如有破坏性变更，请更新版本号并在变更说明里列出受影响的
  组件或任务；注册名需要改名时保留旧名的别名至少一个版本。
- 交付后平台会删除插件里的强行注册、自带 runner 和数据工厂替换，只保留为实验目录准备划分文件、
  `federated.json` 契约和 `federated-join.json` 的部分。

## 7. 需要一起确定的问题

1. **轮次字段**：平台结果和 `metrics.jsonl` 用 `epoch` 表示轮次；如果 DeepPlatform 增加 `round`
   字段，请同时保留 `epoch` 至少一个版本。
2. **`mate.epochs`**：平台按 `local_epochs` 写入；如果联邦任务能直接用房间下发的值构造调度器，
   可以再讨论去掉这个改写。
3. **SCAFFOLD 的学习率**：控制变量需要每一步实际学习率。平台目前使用配置里的名义学习率；框架
   能否把调度器的实际步长提供给算法。
4. **断点续跑**：本次不做，但请让客户端和策略状态可以随检查点保存（协作规范第 10 条）。

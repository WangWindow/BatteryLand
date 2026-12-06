# 联邦学习设计

状态：方案已确认；第 1 步（联邦划分的存储、生成、校验和接口）、第 2 步（策略接口、FedAvg/FedProx、联邦训练任务、实验校验与提交、结果收集）、第 3 步（结果界面）和第 4 步中的 FedOpt、SCAFFOLD 已实现。原实现顺序中的断点续跑未实现，原因见文末。本文记录要做什么、为什么这样做，以及明确不做的部分。给 DeepPlatform 作者的协作规范见[协作规范](../integrations/deeplatform-conventions.md)第二部分。

## 结论

- **范围**：单机模拟。一台机器上，把数据按客户端划分，客户端依次在本地训练，服务器聚合出全局模型。不做加密聚合和差分隐私，不做多机通信。
- **定位**：联邦实验是一种任务类型，算法是它的一个参数。不新设实验大类，校验、调度、权重管理和导出都沿用普通训练的做法。
- **算法**：FedAvg、FedProx、FedOpt 和 SCAFFOLD，另提供集中式训练基线（即普通训练）。四种联邦算法均已实现。
- **参考**：`Federal-Plugin-for-SoH-Model`（FedAvg、FedProx、FedOpt、SCAFFOLD）。它的训练流程为每种算法复制了一份，本地训练写死为 Adam 和加权均方误差，并且依赖另一个训练仓库的接口，所以只移植算法逻辑，不直接复用代码。

## 概念

| 概念 | 说明 |
|---|---|
| 联邦划分 | 一种数据集产物：若干客户端各自的训练成员（按文件名），加一份所有客户端共用的验证集和测试集。 |
| 联邦实验 | 任务类型为联邦训练的实验。配置包括联邦划分、算法、轮数、本地训练轮数，可选的初始模型。 |
| 轮 | 所有客户端各做一次本地训练，服务器聚合一次，评估一次全局模型，记为一轮。 |
| 策略 | 算法实现的五个操作：初始化、客户端本地更新、服务器聚合、评估、保存和恢复状态。 |
| 全局模型 | 每一轮聚合后的模型。最佳轮次和最后一轮的模型登记为权重包。 |

## 数据：联邦划分

- **存储**：新建一种版本化的产物，和现有划分分开保存。现有划分的结构固定为训练、验证、测试三部分，扩展它会牵动已有的校验和界面。
- **内容**：`dataset`、`clients`（每个客户端有名称和成员文件名列表）、`val`、`test`，以及生成方式（方法、随机种子、客户端数量、比例或 Dirichlet 参数）。内容哈希用于去重和版本比对。
- **生成方式**（都基于一个已有划分的训练成员）：
  - 随机等分
  - 按数据集：每个数据集作为一个客户端
  - 按数据集加比例：每个数据集留一定比例在自己名下，其余重新分配
  - 按 Dirichlet 分布
- **校验**：成员文件存在；每个文件只属于一个客户端；客户端成员和共用的验证集、测试集不重叠；至少两个客户端；客户端名称唯一且每个客户端非空。

### 存储字段

表 `federated_splits` 一行保存一个不可变的划分产物：

| 字段 | 说明 |
|---|---|
| `id` | UUID 主键 |
| `name` | 显示名称 |
| `dataset` | 数据集名称，来自基础划分 |
| `base_split_id` / `base_split_version` | 生成时使用的基础划分及版本；后续导入可为空，且不设外键，基础划分删除后产物仍可读 |
| `content_hash` | 载荷的规范 JSON SHA-256，唯一约束；相同内容返回已有行 |
| `payload` | `dataset`、`clients`（`name` 和 `files` 文件名列表）、`val`、`test` |
| `method` | `random`、`by_dataset`、`by_dataset_ratio`、`dirichlet` |
| `seed` | 随机种子；请求省略时生成并记录 |
| `client_count` | 实际客户端数量 |
| `ratio` / `alpha` | 按数据集加比例时记录 ratio，Dirichlet 时记录 alpha，其余为空 |
| `revision` / `created_at` / `updated_at` | 修订号和创建、更新时间 |

生成规则：

- `random`：按文件名排序后用种子洗牌，再切成数量至多相差 1 的客户端，名称 `client-1`…`client-N`。
- `by_dataset`：按成员所属数据源分组，一个数据源一个客户端，客户端名称即数据源名称；可选 `client_count` 必须等于数据源数量。
- `by_dataset_ratio`：仍按数据源建客户端，每个数据源用种子洗牌后保留 `floor(成员数 × ratio)` 个成员，其余集中洗牌后逐个分给当前成员最少的客户端（同数时按客户端顺序）。客户端不会为空。
- `dirichlet`：按 `alpha` 为每个客户端抽取比例，用最大余数法分配整数人数。默认最小客户端大小为 `min(2, floor(训练成员数 / 客户端数))`，最多重试 32 次；仍不满足时从最大客户端逐个转移到不满足者。显式最小大小无法满足时返回 422。

### 接口

路径在 `/api/v1/federated-splits` 下，使用平台统一的 Envelope 和错误格式。

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| GET | `` | `q`、`page`、`page_size` | 分页摘要，不含 `payload` |
| POST | `` | `name`、`base_split_id`、`base_split_version`、`method`、`client_count`、`ratio`、`alpha`、`seed` | 201 详情；内容相同返回已有行 |
| POST | `/preview` | 同创建请求体的生成参数，`name` 可省略 | 每客户端 `member_count`、`labelled_count` 和标签的 `minimum`/`median`/`maximum` |
| GET | `/{split_id}` | — | 详情，含 `payload` |
| GET | `/{split_id}/members` | `client`（必填）、`q`、`page`、`page_size` | 该客户端的电池分页 |
| DELETE | `/{split_id}` | — | `{"deleted": true}` |

`client_count` 对 `random` 和 `dirichlet` 必填；`ratio` 对 `by_dataset_ratio` 必填；`alpha` 对 `dirichlet` 必填。预览统计使用现有标签解析器（`datasets/analysis/labels.py`），同时读取数据源描述符和 provider 自带的标签。

## 运行

- **一个实验是一个任务**，占一个 GPU 槽位，客户端在任务内依次训练。不拆成多个子任务。
- **进度**：每轮写一条指标记录，字段 `epoch` 等于轮次。界面按轮次显示曲线，调度器按轮次看到进度。
- **断点续跑**：第一阶段不做。轮数由用户在配置里控制。

## 结果

- **每轮记录**：训练损失，全局模型在验证集和测试集上的 RMSE、MAPE、Acc@15%。
- **最佳轮次**：验证集 MAPE 最小的那一轮，与参考实现一致。选取规则写进 `best_result.json`。
- **各客户端的指标**：只在最佳轮次和最后一轮记录，保存在单独的文件里，避免结果过大。
- **权重**：最佳轮次和最后一轮的全局模型各登记为一个权重包，包含模型权重、`label_scaler`、`life_class_scaler`，可以用于评估、微调和导出。中间轮次的模型留在实验目录里，不登记。

## 策略接口

策略只负责计算，数据、模型、设备、日志和检查点由平台和插件统一负责。

| 操作 | 输入 | 输出 |
|---|---|---|
| `initialize` | 全局模型参数、客户端列表、配置 | 算法状态 |
| `client_update` | 客户端数据、全局模型参数、算法状态、配置 | 更新量、样本数、本地指标、状态增量 |
| `aggregate` | 各客户端的更新、算法状态、配置 | 新的全局模型参数、新状态 |
| `evaluate` | 全局模型参数、数据集、配置 | 指标 |
| `save_state` / `load_state` | — | 可续跑的状态 |

- 接口定义在适配层（`batteryland/provider/`），和框架无关。
- 算法实现在 DeepPlatform 插件里。以后 DeepPlatform 作者按同样的接口提供算法时，可以直接替换，核心代码和界面不用改。

## FedOpt 与 SCAFFOLD

### FedOpt

本地训练与 FedAvg 相同；算法全部在服务器。每轮服务器保留轮次开始时的全局参数
`w_start`，用样本数加权平均得到客户端目标 `w_avg`，把二者的差当作伪梯度
`g = w_start - w_avg`，再用一个服务器优化器走一步。支持的服务端优化器：

- `adam`：一阶矩和二阶矩的指数滑动平均，按步数做偏差修正，分母加 `server_tau`。
- `sgd`：带动量的 SGD，`m ← server_beta1 · m + g`，步长为 `m`；`server_beta1` 就是动量系数。
- `yogi`：二阶矩按 `v ← v + (1 - server_beta2) · sign(g² - v) · g²` 更新，其余与 Adam 相同。
- `adagrad`：`v ← v + g²`，不做偏差修正。

`adam`、`yogi`、`adagrad` 的一阶矩与参考实现一致，使用 `m_hat = m / (1 - beta1^t)`；
`sgd` 使用标准的 PyTorch 式动量累积。服务器状态 `{t, m, v, parameters}`（`parameters` 即轮次
开始的 `w_start`）全部保存在策略状态里，`save_state` / `load_state` 深拷贝往返，因此可以从
恢复的状态继续聚合。

### SCAFFOLD

每个客户端维护控制变量 `c_i`，服务器维护 `c`。客户端每一步在梯度上加入 `c - c_i`；
实现上用线性损失项 `Σ (c - c_i) · w` 表达，它对参数的梯度恰好就是 `c - c_i`，和参考实现
直接改梯度等价。客户端跑完 K 步后上报新的控制变量：

```
c_i⁺ = c_i - c + (w_start - w_i) / (K · lr)
```

服务器按所有客户端的变差更新 `c`，并按 `scaffold_server_lr` 向客户端均值移动全局参数：

```
c⁺   = c + mean_i(c_i⁺ - c_i)
w⁺   = w_start + scaffold_server_lr · (w_avg - w_start)
```

`K` 是本地批次数（策略在目标函数回调里计数），`lr` 读取实验配置的
`optimizers.params.lr`。参考实现本身假定固定的本地学习率；若调度器改变实际步长，
分母仍使用名义学习率，和参考实现的前提一致。每个客户端的控制变量按客户端名称保存在
策略状态中，`save_state` / `load_state` 往返保留服务器和全部客户端的控制变量。

### 策略参数

界面根据 provider 声明的 JSON Schema 渲染这些字段；所有字段都有默认值，可以省略。

| 策略 | 参数 | 类型 | 默认值 | 说明 |
|---|---|---|---|---|
| fedopt | `server_optimizer` | `adam` / `sgd` / `yogi` / `adagrad` | `yogi` | 服务器优化器；`sgd` 用 `server_beta1` 作动量系数 |
| fedopt | `server_lr` | number > 0 | `0.01` | 服务器学习率 |
| fedopt | `server_beta1` | number，[0, 1) | `0.9` | 一阶矩衰减；`sgd` 时为动量 |
| fedopt | `server_beta2` | number，[0, 1) | `0.99` | 二阶矩衰减（`adam`、`yogi`） |
| fedopt | `server_tau` | number > 0 | `0.01` | `adam` / `yogi` / `adagrad` 分母下限 |
| scaffold | `scaffold_server_lr` | number > 0 | `1.0` | 服务器向客户端均值移动的步长；`1` 即普通加权平均 |

SCAFFOLD 的本地学习率不是策略参数，来自实验配置的优化器；本地步数由运行器实际执行时
计数，用户不需要填写。

## 本地训练

- 本地训练使用 DeepPlatform 的组件：模型来自配置里的 `model`，优化器、损失、调度器同样来自配置。参考实现写死的 Adam 和均方误差作为默认值，不作为限制。
- 数据工厂使用 DeepPlatform 自己的 `BatteryLifeDatasetFactory`。平台为每个客户端准备一份划分文件，验证集和测试集共用。
- 标签的标准化参数在训练开始时确定，各客户端和各轮共用。

## 实验：校验与提交

- **配置里的任务类型**是联邦训练，参数包括 `strategy`、`rounds`、`local_epochs`，都写在
  `task.params` 里，和普通任务共享同一套回执绑定和结构校验。
- **实验引用一个联邦划分**（`federated_split_id`，不可变，只按 id 引用），由平台保存和解析，
  用户不需要在配置里写路径。普通划分和联邦划分二选一。
- **初始模型可选**：绑定一个已有的权重包时，第一轮从它开始；不绑定时随机初始化。
- **校验**检查联邦划分存在且可用、算法已注册、策略参数符合 schema、轮数和本地轮数为正整数、
  绑定权重与模型定义匹配。问题以 `federated_*` limitation code 返回，不改变普通训练的行为。
- **提交**时平台为每个客户端生成划分文件，准备数据目录和标签，写入算法和轮数参数，然后像普通
  训练一样启动。

最终配置形状：

```yaml
mate:
  seed: 7
  device: auto
  experiment: federated-demo
  epochs: 1          # 用户值；prepare 会强制改成 local_epochs
task:
  type: BatteryLifeFederated
  params:
    strategy:
      name: fedprox
      parameters: {mu: 0.1}
    rounds: 2
    local_epochs: 1
datafactory: ...      # BatteryLifeDatasetFactory，dataset 与联邦划分一致
# model / optimizer / scheduler / loss / metric / validate 与普通训练相同
```

`GET /api/v1/training/tasks` 为联邦任务返回 `kind: federated`、任务参数 schema，以及
`federated.runner` 和每个策略的 `parameters` schema；没有联邦能力的 provider 不列出该任务。
`POST /api/v1/training/validation` 与 `/api/v1/validated-experiments` 接受
`federated_split_id`，与 `split_id` + `split_version` 互斥；校验结果的 `split` / `split_text`
是联邦划分载荷，回执以 `{"federated_id": ...}` 绑定它。列表和详情都暴露该引用。

## 执行与结果收集

- `prepare` 把联邦划分写成每个客户端一份 provider 划分文档（共享 val/test 也附在客户端文档里），
  另写共享的 `val.json`、`test.json` 和 `federated.json` v1；绑定权重写入 `initial_weights`，
  并保持其文件身份。`spawn` 对这个任务启动 `providers/deeplatform/federated/runner.py`，
  仍由同一个进程监督器写 `console.log`、处理停止信号。
- 结构校验桥在解释器内用和 runner 相同的注册函数安装 `BatteryLifeFederated`，provider 的任务表
  保持不变。
- 每轮一条 `metrics.jsonl`（`epoch` = 轮次）。结果收集把 `checkpoint/best` 和
  `checkpoint/last` 分别登记为权重包（中文名区分“最佳轮次”和“最后一轮”），
  `federated_clients.json` 作为普通产物登记；调度器的训练进度按已完成轮数 / 总轮数报告。

## 界面

- **数据集页**：新建联邦划分（选择基础划分、生成方式、客户端数量），查看每个客户端的成员数量和标签分布。
- **新建实验**：任务类型选联邦训练后，选择联邦划分、算法、轮数、本地训练轮数和可选的初始模型。
  算法下拉列出 provider 声明的 fedavg、fedprox、fedopt 和 scaffold；参数表单按上一节的
  schema 渲染，FedAvg 没有参数，FedProx 填 `mu`，FedOpt 和 SCAFFOLD 填各自的服务器参数。
- **实验详情**：按轮次的指标曲线；最佳轮次和最后一轮的各客户端指标。
- **权重页**：联邦实验产出的权重包和其他权重一样列出。

## 明确不做

- 加密聚合、差分隐私、安全多方计算。
- 多机通信、真实的分布式客户端、客户端抽样和掉线处理。
- 按客户端拆分子任务并行训练（多块 GPU 的并行留待以后）。
- 断点续跑：不在本阶段实现。策略接口已经提供 `save_state` / `load_state`，FedOpt 和 SCAFFOLD
  的状态也能完整往返；但续跑还需要平台决定是否允许一次提交复用上一次的执行目录，
  这是执行层和存储层的决定，不是算法层能单方面完成的。

## 实现顺序

1. 联邦划分的存储、生成、校验和接口。
2. 策略接口，FedAvg 和 FedProx，联邦训练任务，以及校验和提交。
3. 结果收集和界面。
4. FedOpt、SCAFFOLD（已实现），以及续跑（未实现，原因见上一节）。

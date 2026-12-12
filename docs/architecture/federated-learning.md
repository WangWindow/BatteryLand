# 联邦学习设计

平台已接通联邦划分、实验校验与提交、训练、结果归档和展示。默认在**一个进程内**运行；
显式启用[房间模式](federated-f3-acceptance.md)时，平台启动本机客户端，由独立项目
`BatteryLand-server` 协调聚合。每轮客户端各训练 `local_epochs`，运行 `rounds` 轮后默认
返回最后一轮全局模型。房间暂不支持重启续跑、可选验证和提前停止。

## 结论

- **拓扑**：平台调度器拥有实验任务；本仓库是客户端，负责本地数据、模型、训练和上传；独立服务端
  项目拥有房间、客户端名单、加入凭证、轮次调度、聚合、评估和结果文件。
- **算法**：FedAvg、FedProx、FedOpt 和 SCAFFOLD，另提供集中式训练基线（即普通训练）。四种联邦
  算法均已实现。服务端和客户端插件分开开发：客户端插件只负责本地目标函数和上传内容，服务端插件
  只负责初始化、下发上下文和聚合。
- **通信**：HTTP + Pydantic/OpenAPI 模型。当前先由本仓库的 `src/batteryland_federated/protocol.py` 镜像客户端侧的线协议；
  服务端项目发布自己的协议包后，以它为准。以后可以替换传输层（例如多机消息队列），不改变算法接口。
- **兼容**：本仓库保留四种算法的服务端半边，供进程内 runner 使用；它们按算法分文件，
  与独立服务端的实现对照验证。房间路径不会自动替换默认进程内路径。

## 框架选型

维护者于 2026-12-08 决定：**以自己的 HTTP 房间协议为核心**，不把 Flower（flwr 1.45）作为服务端或客户端的框架。

依据是对 Flower 的一次实测（只动临时目录，结论来自真实运行）：

- **能用的**：Python 3.14.7 上可安装运行；3 节点单机仿真跑通 FedAvg、FedProx、FedAdam；TLS 与节点公钥认证可用；自定义 Strategy 能做模型校验、丢弃坏回复、记录节点 id，SCAFFOLD 的草图也能跑通。
- **缺的**：没有房间、加入密钥、客户端 id 和 token、训练许可、每轮最少份数；等待节点加入没有截止时间（3 个节点等第 4 个，两分多钟也不会失败）；进度只有日志和 protobuf 的控制接口；SCAFFOLD 和模型校验都不是内置的。
- **重的**：基础版 52 个包、212 MB，带仿真 418 MB；3 个节点常驻约 8 个进程、1.15 GB 内存；客户端代码只能由服务端下发，节点不能运行固定的本地代码；1.44 刚重做过消息系统。
- **结论**：保留房间语义时，用 Flower 并不能少写服务端——房间控制面仍要自己写，还要多写一层适配并承担它的运维。

Flower 不作为运行时；参考其训练轮数、评估等成熟设计，另用它的**服务端策略**做聚合数值对照。对照脚本是
`scripts/flower-crosscheck/crosscheck.py`：4 个客户端（样本数 4/8/15/16）各返回自己的
当前全局参数加固定 `delta_i(round)`，跑 5 轮，分别驱动本仓库的 `ServerStrategy` 和
Flower 1.45 的 `FedAvg` / `FedAdam` / `FedYogi` / `FedAdagrad`。FedAvg 和 FedAdagrad
直接按 `1e-5` 相对差比较；FedAdam/FedYogi 另外用两个纯 NumPy 参考步核对：本仓库的
教科书形式（必须一致到 `1e-9`）和 Flower 1.45 实际公式的镜像（必须一致到 `1e-9`）。
命令（Flower 不进入项目依赖，只在 uv 的临时环境里安装）：

```bash
uv run --with "flwr[simulation]==1.45.0" --with numpy --with safetensors \
  python scripts/flower-crosscheck/crosscheck.py
```

实测（2026-12-08，Flower 1.45.0；服务端学习率 0.1，β1=0.9，β2=0.99，τ=0.001；
Adagrad 按 Flower 的口径取 β1=0；表中是 5 轮内的最大相对差）：

| 算法 | 本项目 vs 教科书参考 | Flower vs 镜像公式 | 本项目 vs Flower | 结论 |
|---|---:|---:|---:|---|
| FedAvg | — | — | 2.0e-13 | 直接比较，一致 |
| FedAdagrad | — | — | 2.8e-15 | 直接比较，一致（β1=0 映射） |
| FedAdam | 1.9e-16 | 4.4e-15 | 0.94 | 约定不同，不预期一致 |
| FedYogi | 2.5e-16 | 6.4e-16 | 1.42 | 约定不同，不预期一致 |

FedAvg/FedAdagrad 与 Flower 在机器精度内一致。FedAdam/FedYogi 的“本项目 vs Flower”
差距来自 Flower 1.45 的早期轮次缩放：`FedAdam` 的 `eta_norm` 指数取
`server_round + 1`（比当前步超前一步），`tau` 加在未校正的分母上；`FedYogi` 直接用
未校正的 `m_t`/`v_t`。本项目采用按步数偏差校正的标准形式（Adam 即 Kingma–Ba，
Yogi 沿用 FedOpt 参考实现的同一校正方式），和项目文档引用的参考实现一致，所以这两项
本来就不应相等；这不是哪一边的错误。脚本只把这一差距作为信息输出，所有必需比较通过时
以 0 退出。

SCAFFOLD 没有 Flower 对应物；FedProx 的差异在客户端近端项，服务端就是 FedAvg，不重复
测试。以后需要跨机构的标准联邦时，再评估 Flower 作为可选的接入方式。

**规则一致性**：房间声明它要求的联邦规则版本（算法名称、参数和客户端规则的版本），客户端在加入时核对，不匹配就拒绝。需要时服务端再下发签名的规则包。

**客户端分两层**：联邦规则层（怎么参加一轮、算法的本地部分、打包更新和指标）和本地训练层（模型、数据、优化器、GPU、训练运行时）。联邦规则层只通过本地训练接口调用本地训练层——`signature()`、`start_round(global_parameters)`、`train(objective, local_epochs)`；换训练引擎只改本地实现，不动联邦规则。

## 概念

| 概念 | 说明 |
|---|---|
| 联邦划分 | 一种数据集产物：若干客户端各自的训练成员（按文件名），加一份所有客户端共用的验证集和测试集。 |
| 联邦实验 | 任务类型为联邦训练的实验。配置包括联邦划分、算法、轮数、本地训练轮数，可选的初始模型。 |
| 服务端项目 | `BatteryLand-server`，独立部署。管理房间、加入凭证、训练许可、轮次超时、聚合、评估和结果。 |
| 客户端 | 本仓库运行的一端：一个本地训练实现 + 一个 `ClientStrategy`，通过 HTTP 加入服务端房间。 |
| 房间 | 服务端上的运行实例。等待目标客户端加入，然后按轮下发任务，直到完成、失败或中止。 |
| 轮 | 客户端各做一次本地训练并上传，服务端聚合一次，评估一次全局模型，记为一轮。 |
| 客户端插件 | 算法在客户端的一半：`start` 生成 `LocalObjective`，`finish` 把本地结果变成 `ClientUpdate`。 |
| 服务端插件 | 算法在服务端的一半：`initialize`、`client_context`、`aggregate`、`save_state` / `load_state`。 |
| 全局模型 | 每一轮聚合后的模型。最佳轮次和最后一轮的模型登记为权重包。 |

## 数据：联邦划分

- **声明**：联邦实验在 YAML 的 `batteryland.split` 里写基础划分（和普通实验相同），在
  `batteryland.federated` 里写划分设置；平台在[校验与提交](#实验校验与提交)时计算各客户端的分配。
  不再有「联邦划分」页面，也不需要在实验之外先创建划分。
- **内容**：`dataset`、`clients`（每个客户端有名称和成员文件名列表）、`val`、`test`，以及生成方式（方法、随机种子、客户端数量、比例或 Dirichlet 参数）。记录保存整份载荷，`content_hash` 是包含基础划分和规范化设置的完整身份。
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
| `name` | 平台生成的名称 `auto:<content_hash 前 16 位>`，稳定且不在界面展示 |
| `dataset` | 数据集名称，来自基础划分 |
| `base_split_id` / `base_split_version` | 计算时使用的基础划分及版本；旧记录可为空，且不设外键，基础划分删除后产物仍可读 |
| `content_hash` | 完整身份的规范 JSON SHA-256，唯一约束；相同基础划分、设置和载荷只有一行 |
| `payload` | `dataset`、`clients`（`name` 和 `files` 文件名列表）、`val`、`test` |
| `method` | `random`、`by_dataset`、`by_dataset_ratio`、`dirichlet` |
| `seed` | 随机种子，必须在声明里显式给出；平台不生成种子，也不把种子写回文档 |
| `client_count` | 实际客户端数量 |
| `ratio` / `alpha` | 按数据集加比例时记录 ratio，Dirichlet 时记录 alpha，其余为空 |
| `revision` / `created_at` / `updated_at` | 修订号和创建、更新时间 |

生成规则：

- `random`：按文件名排序后用种子洗牌，再切成数量至多相差 1 的客户端，名称 `client-1`…`client-N`。
- `by_dataset`：按成员所属数据源分组，一个数据源一个客户端，客户端名称即数据源名称；可选 `client_count` 必须等于数据源数量。
- `by_dataset_ratio`：仍按数据源建客户端，每个数据源用种子洗牌后保留 `floor(成员数 × ratio)` 个成员，其余集中洗牌后逐个分给当前成员最少的客户端（同数时按客户端顺序）。客户端不会为空。
- `dirichlet`：按 `alpha` 为每个客户端抽取比例，用最大余数法分配整数人数。默认最小客户端大小为 `min(2, floor(训练成员数 / 客户端数))`，最多重试 32 次；仍不满足时从最大客户端逐个转移到不满足者。显式最小大小无法满足时返回 422。

### 接口

路径在 `/api/v1/federated-splits` 下，使用平台统一的 Envelope 和错误格式。列表、创建和删除接口已随「联邦划分」页面移除；旧记录仍可按 id 读取。

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| POST | `/preview` | `base_split_id`、`base_split_version`、`method`、`client_count`、`ratio`、`alpha`、`seed`（必填） | 每客户端 `member_count`、`labelled_count` 和标签的 `minimum`/`median`/`maximum`，以及基础划分、`content_hash`、`settings_sha256` |
| GET | `/{split_id}` | — | 详情，含 `payload` |
| GET | `/{split_id}/members` | `client`（必填）、`q`、`page`、`page_size` | 该客户端的电池分页 |

`client_count` 对 `random` 和 `dirichlet` 必填；`ratio` 对 `by_dataset_ratio` 必填；`alpha` 对 `dirichlet` 必填。预览不写库，请求里没有名称，也不会生成种子。预览统计使用现有标签解析器（`datasets/batteries/reading/labels.py`），同时读取数据源描述符和 provider 自带的标签。

## 两个插件接口

两个接口都定义在 `src/batteryland_federated/contract.py`。它们共享记录
类型，但职责分开：客户端插件不碰聚合，服务端插件不碰数据、模型和设备。服务端项目将来只依赖
服务端接口；本仓库只依赖客户端接口。过渡期两边都留在这里，是为了让进程内 runner 能组合它们。

### 客户端插件 `ClientStrategy`

| 操作 | 输入 | 输出 |
|---|---|---|
| `start` | 服务端下发的上下文、本轮全局参数、客户端配置 | `LocalSession`（可选 `LocalObjective` 和本客户端本轮记账） |
| `finish` | 同一个 `LocalSession`、本地训练结果、上下文、全局参数、配置 | `ClientUpdate`（参数、样本数、指标、本客户端上报的状态） |

`LocalTrainer` 仍由运行器提供：它重置到全局参数、跑 `local_epochs` 并返回
`LocalTrainingResult`。FedAvg 返回空 session，FedProx 返回近端目标函数，SCAFFOLD 返回控制变量
修正目标函数。`config` 至少含 `client_name`；SCAFFOLD 还从中读取本地学习率。

### 服务端插件 `ServerStrategy`

| 操作 | 输入 | 输出 |
|---|---|---|
| `initialize` | 全局模型参数、客户端列表、配置 | 算法状态 |
| `client_context` | 算法状态、单个客户端 | 该客户端本轮可见的状态切片 |
| `aggregate` | 各客户端更新、算法状态、配置 | 新的全局模型参数、新状态 |
| `save_state` / `load_state` | — | 可续跑的状态 |

`client_context` 是模型校验和状态隔离的关键：SCAFFOLD 只返回服务器控制变量和**该客户端自己的**
控制变量，绝不携带其他客户端的控制变量。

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

### FedOpt 与 SCAFFOLD

#### FedOpt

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

#### SCAFFOLD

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

## 通信接口

服务端项目拥有协议。本仓库的 `src/batteryland_federated/protocol.py` 先镜像客户端需要的部分；服务端发布协议包后以它为准。
路径前缀 `/api/v1`，成功和错误都沿用平台形状：

```json
{"code": 0, "message": "ok", "data": {}}
{"code": 2005, "message": "客户端模型与服务端参考模型不一致",
 "data": {"error": "model_mismatch", "details": {}}}
```

错误符号：`invalid_input` 422、`not_found` 404、`unauthorized` 401（加入密钥、客户端令牌或
操作员令牌错误）、`conflict` 409（房间状态不允许、名称被占用、轮次已关闭、没有训练许可）、
`model_mismatch` 409（模型签名不一致，`details` 列出差异）、`invalid_update` 422（非有限值、
样本数非正）、`internal` 500。

### 客户端端点

| 方法 | 路径 | 请求 | 响应 |
|---|---|---|---|
| POST | `/rooms/{room_id}/join` | `join_secret`、`client_name`、`signature` | `client_id`、`client_token`、轮数、本地轮数、策略名和参数、`poll_seconds` |
| GET | `/rooms/{room_id}/task?wait_seconds=` | 长轮询 | `waiting` / `train`（轮次、模型版本、本地轮数、剩余时间、客户端上下文）/ `completed` / `failed`（原因） |
| GET | `/rooms/{room_id}/model?version=` | 模型版本 | safetensors 字节 |
| PUT | `/rooms/{room_id}/rounds/{round}/update` | multipart：`weights` + `meta` JSON（样本数、指标、客户端状态） | 接受结果 |

客户端令牌用 `Authorization: Bearer <client_token>`；房间 id 在路径里。加入密钥只在创建房间时
由服务端返回一次。

服务端还提供操作员端点（创建/查看/中止房间、读取进度、结果、最佳/最后权重），由服务端项目实现；
它们不属于本仓库客户端库的职责。

### 服务端房间流程（服务端项目的约定）

- 创建房间时校验初始模型，生成参考签名；等待客户端加入，超过 `join_timeout_seconds` 就失败。
- 加入时必须通过加入密钥、名称可用、签名等于参考签名；满了以后进入训练。
- 每轮最多同时发出 `max_concurrent` 个训练许可；没有许可的客户端长轮询等待。轮次在收到
  `min_updates` 个上传（默认全部客户端）或 `round_timeout_seconds` 到期时关闭；低于
  `min_updates` 记为 `too_few_updates`。
- 上传先校验签名、有限值和样本数；校验失败释放许可并记录一次拒绝，客户端可以重新申请许可
  再试。轮次关闭后聚合、调用评估器并记录其返回的指标；有可用验证指标时才据此选择最佳轮次，
  默认空评估器不提供这样的指标。
- 失败原因：`join_timeout`、`too_few_updates`、`aborted`、`error`。中止只能由操作员发起。

## 客户端循环

`src/batteryland_federated/client/session.py` 的 `FederatedSession` 按以下
顺序运行，直到服务端返回 `completed` 或 `failed`：

1. 用加入密钥、客户端名称和 `worker.signature()` 加入房间，拿到令牌、轮数和策略参数；
2. 长轮询 `task`；
3. 收到 `train` 后下载对应版本的全局模型并解码；
4. `worker.start_round(global_parameters)` 把模型装进本地训练实现；
5. 用同一对策略创建客户端半边，调用 `start` 得到 `LocalSession`；
6. 在**线程**里执行 `worker.train(session.objective, local_epochs)`，避免阻塞事件循环；
7. 调用 `finish` 生成 `ClientUpdate`，把参数编码成 safetensors，把客户端状态编码成“二进制张量
   + JSON 树”，连同样本数和指标上传；
8. 若服务端拒绝（`invalid_update` / `conflict`），重新申请许可并重试，次数有上限；认证失败和
   模型不一致直接抛出带类型的错误。

`worker` 只需要实现：

- `name`
- `signature()` → `{参数名: {"shape": [...], "dtype": "..."}}`
- `start_round(global_parameters)`
- `train(objective, local_epochs) -> LocalTrainingResult`
- 可选 `local_learning_rate`（SCAFFOLD 需要）

传输层可注入，测试用 `httpx.MockTransport` 脚本化的假服务端跑完整循环，不需要真实房间实现。
每次被接受的轮次记入 `SessionOutcome.rounds`（轮次、样本数、上传指标、本地训练秒数），也可通过
`FederatedSession(on_round=...)` 回调逐轮处理；这两个接口不改变 worker 接口。

## 客户端加入房间

### 本地训练实现 `LocalWorker`

`providers/deeplatform/federated/client.py` 的 `LocalWorker` 把 DeepPlatform 的模型、数据、
优化器、调度器、损失和设备接到上面的 worker 接口上，只服务 `federated.json` 里指定的一个
客户端划分。它由 `FederatedClientTask` 创建，配置和普通实验完全一样：`Frame` 仍然构建
`model`、`optimizers`、`schedulers`、`loss`、`datafactory` 和 `runtime`。

| 成员 | 行为 |
|---|---|
| `name` | `federated.json` 里该客户端的名称，也是加入房间和上传时使用的名字。 |
| `signature()` | 从框架模型的 `state_dict()` 经 `batteryland_federated.signature` 导出；服务端在加入和上传时用它校验模型结构。 |
| `start_round(global_parameters)` | 把服务端下发的本轮全局参数放到训练设备上，保留给 FedProx/SCAFFOLD 的目标函数使用。 |
| `train(objective, local_epochs)` | 重置模型到全局参数，按配置的优化器和调度器跑 `local_epochs` 个本地 epoch；策略目标函数逐批包裹损失。 |
| `local_learning_rate` | 从 `optimizers.params.lr` 读出名义学习率；SCAFFOLD 需要它计算控制变量。 |

本地循环只有一份：`providers/deeplatform/federated/base.py` 的 `LocalTrainer`，进程内 `FederatedTask` 和真实客户端
`FederatedClientTask` 都调用它。数据工厂的构造也抽到同一处（`factory_spec`、
`build_factory`、`build_train_loader`），由 `federated.json` 的 `split_file` 注入该客户端的
划分文档；进程内任务额外用合并的训练划分拟合共享的标签 scaler，真实客户端只拟合自己本地的
数据。

### runner 客户端模式

`providers/deeplatform/federated/runner.py` 增加了一种客户端模式。除了普通的
`--experiment-dir`、`--provider-root` 和 `--runtime-root`，再传：

```bash
python runner.py --experiment-dir RUN_DIR \
    --provider-root PROVIDER_CHECKOUT --runtime-root RUNTIME_DIR \
    --server http://127.0.0.1:8317 --room ROOM_ID --client CLIENT_NAME \
    --join-secret-file PATH
```

| 参数 / 环境变量 | 说明 |
|---|---|
| `--server` | 服务端根地址（只允许 `http` / `https`）。 |
| `--room` | 房间 id。 |
| `--client` | 客户端名称，必须出现在该运行目录的 `federated.json` 里。 |
| `--join-secret-file` | 存放加入密钥的文件；前后空白会去掉，空文件报错。 |
| `BATTERYLAND_FEDERATED_JOIN_SECRET` | 没有传文件时从环境变量读取加入密钥。 |

三个客户端参数必须同时给出；只给其中一个、或者单独给 `--join-secret-file`，都会直接报错。
加入密钥**不能**作为命令行参数传入，因此不会出现在进程列表里。客户端模式在
`Frame.run_prepared` 之前调用 `install_federated_client_task()`，把 `FederatedClientTask` 注册
到和进程内任务相同的 `BatteryLifeFederated` 类型；`config.yaml` 和 `task.params` 的形状、校验
规则都保持不变。

`federated.json` 的 `clients` 仍然列出全部客户端和各自的 `split_file`，但每个客户端进程只读取
`--client` 指定的那一份；`val` / `test` 只用于满足契约校验（客户端不做集中评估）。完成时进程
退出码为 0；服务端返回 `failed`（加入超时、更新不足、被中止、服务端错误）时任务抛出
`FederatedClientFailure`，进程以非零码退出，平台进程监督器会记录失败。SIGINT / SIGTERM 仍走
原来的 `KeyboardInterrupt` 路径，`status.json` 记为 `interrupted`。

### 本地摘要 `federated-client.json`

每个客户端任务结束时在自己的运行目录写 `federated-client.json`，即使房间失败也会写：

```json
{
  "client": "client-1",
  "room": "<room_id>",
  "status": "completed",
  "best_round": 1,
  "rounds_trained": 1,
  "failure": null,
  "detail": "",
  "rounds": [
    {"round": 1, "samples": 4, "metrics": {"loss": 0.42}, "seconds": 0.31}
  ]
}
```

`rounds` 只包含服务端真正接受的本地轮次；被拒绝后重试的轮次不重复计数。`metrics` 是该客户端
上传给服务端的本地指标，`seconds` 是本地训练耗时。服务端的聚合结果、最佳轮次和验证/测试指标
仍以服务端为准，这个文件只记录本机视角。客户端任务的普通训练日志、`metrics.jsonl` 和
`status.json` 由 `Frame` 照常写。

### 平台房间模式（F3，已接入）

维护者于 2026-12-08 批准下列接法：平台从环境持有操作员令牌；建房响应只返回一次共享加入密钥，
平台为每个客户端将它写入各自权限为 `0600` 的临时文件，使用 `--join-secret-file` 传入，
加入或中止后删除；本机多个客户端
进程可以共用一块 GPU。进程内模式仍是默认，房间模式是显式启用的可选路径；服务端协议包发布前
继续用协议镜像和现有契约测试。

F3 的正常与故障路径逐项验收见[房间模式验收用例](federated-f3-acceptance.md)。
服务端重启后房间丢失时先失败关闭，不自动续跑；房间模式本轮只显式启用，不替换默认进程内路径。

房间模式不改变现有实验的默认执行方式。服务端当前按进程保存房间，创建房间没有幂等键；默认
评估器不返回验证集指标，因此不能把它的“最佳轮次”当成与进程内验证指标等价。是否成为默认另行
决定；建房结果不明时不得盲目重试。
操作员客户端和权限为 `0600` 的密钥文件辅助模块（`76c90cb`）已被 F3 的房间控制进程
（`4ae8f23`）使用：平台显式启用房间模式时，控制进程建房、拉起本机客户端并归档结果。

**轮数与模型选择（维护者于 2026-12-08 确认的 F3 默认语义）**：每一轮先让客户端各训练指定的
`local_epochs`，再聚合成一个全局模型；`rounds` 是联邦轮数，并不是训练总 epoch 数。
F3 默认按预设轮数跑完，以最后一轮的全局模型作为结果；验证评估和提前停止以后可作为显式配置，
不能把它们误称为已实现。**最后一轮不等于验证集上的最佳轮次**。参考 Flower 的
`FedAvg.start`：默认按 `num_rounds` 运行，返回最终模型及可用指标；可以另配客户端评估、
服务端 `evaluate_fn` 和提前停止回调，框架并不会自动从所有轮次挑出
验证最优的权重（参见 [Flower 策略指南](https://flower.ai/docs/framework/how-to-use-strategies.html)
与 [FedAvg API](https://flower.ai/docs/framework/ref-api/flwr.serverapp.strategy.FedAvg.html)）。
Flower 用作设计参照和算法对照，不改变前述独立 HTTP 房间协议的选型。

进程内执行仍在共享验证集上逐轮计算 `val_mape`，分别保存验证最优权重 `checkpoint/best`
和最后一轮权重 `checkpoint/last`；**默认结果的指标、预测及轮次改用最后一轮**。
`best_result.json` 是宿主既有的结果文件名，新记录以 `selection_rule: last_round` 标明内容，
并单独保留 `validation_best_round`；`federated_clients.json` 的 `selection_rule` 仍指验证最优
权重的选择规则，而不是默认结果。旧实验记录不改写。独立服务端的默认 `NullEvaluator` 返回
空指标；房间跑完后虽把 `best_round` 兜底指向最后一轮，它并非按验证集选出。房间模式已把
默认结果明确标为“最后一轮”，不以此填充“验证最佳”含义。可选验证评估和提前停止的指标、
验证数据位置、归档规则以及服务端的 `best_round` 表达方式需另行设计与验收。

房间模式的执行流程（已实现，`4ae8f23`；显式启用时代替进程内 runner）：

1. **准备运行目录和初始模型**：`providers/deeplatform/federated/room/room_preparation.py` 核对 `prepare`
   写出的 `config.yaml`、`federated.json`，为每个客户端建立独立运行目录。
   `providers/deeplatform/federated/room/room_model.py` 通过训练解释器调用桥接脚本，写出并校验初始
   safetensors 模型。
2. **建房间**：`providers/deeplatform/federated/room/room_controller.py` 通过操作员接口
   `POST /api/v1/operator/rooms` 创建房间，上传初始模型，指定轮数、本地轮数、客户端数量、超时和策略。
   加入密钥只在这次响应里出现一次。
3. **启动客户端**：控制进程用训练解释器启动 `providers/deeplatform/federated/runner.py` 的客户端模式，
   加入密钥写进该客户端目录下权限为 `0600` 的文件，经 `--join-secret-file` 传入，不进入命令行或
   子进程环境；平台同时记录房间 id 和客户端名称。
4. **收集结果**：控制进程等待客户端正常退出，拉取最后一轮权重并校验。
   `providers/deeplatform/federated/room/room_results.py` 核对各客户端 `federated-client.json`
   与服务端的最后一轮记录，写入权重、逐轮指标和结果摘要。
   进度按 `completed_rounds / rounds` 报告。
5. **停止与超时**：停止实验时既中止房间（`POST .../abort`），也向客户端进程组发信号；客户端
   的 `KeyboardInterrupt` 路径保持现有语义。加入超时和每轮超时由房间负责，平台只负责把实际
   结果写回执行回执。

操作员令牌只从平台环境读取，仅房间控制进程可见；客户端只接收服务端 URL、房间 id、客户端
名称和加入密钥文件。

## 模型校验

服务端在创建房间时从初始模型导出参考签名；客户端在加入时上报自己的签名。签名是
`{参数名: {"shape": [...], "dtype": "float32"}}`，通过鸭子类型读取，不要求客户端安装 torch。
比较会列出缺少、多出、形状和数据类型差异（中文）。上传时服务端还会：

- 重新比较签名，结构不一致返回 `model_mismatch`；
- 检查所有值为有限数，非有限值返回 `invalid_update`；
- 要求样本数为正。

客户端库在加入前就发送签名，因此模型不对的客户端不会进入训练；上传阶段的检查防止客户端
在本地改动结构或写坏数值。编码使用 safetensors：训练环境里有 torch 时用 torch，否则用 NumPy；
零维缓冲区（例如 BatchNorm 的 `num_batches_tracked`）会在编码时记录并在解码时恢复形状。
bfloat16 只在 torch 路径可用。

## 本地训练

- 本地训练使用 DeepPlatform 的组件：模型来自配置里的 `model`，优化器、损失、调度器同样来自配置。参考实现写死的 Adam 和均方误差作为默认值，不作为限制。
- 数据工厂使用 DeepPlatform 自己的 `BatteryLifeDatasetFactory`。平台为每个客户端准备一份划分文件，验证集和测试集共用。
- 标签的标准化参数在训练开始时确定。进程内 runner 用所有客户端训练成员合并后的数据拟合一次，再分给各客户端；真实客户端只拿到自己的数据，因此各自用本地训练集拟合自己的 scaler（服务端不共享数据）。

## 实验：校验与提交

- **配置里的任务类型**是联邦训练，参数包括 `strategy`、`rounds`、`local_epochs`，都写在
  `task.params` 里，和普通任务共享同一套回执绑定和结构校验。
- **划分在 YAML 里声明**：`batteryland.split` 是基础划分（含义与普通实验相同），
  `batteryland.federated` 是平台计算划分的设置。两者只在联邦任务上、且同时出现时合法。
  旧写法 `batteryland.federated_split: <uuid>` 继续表示「引用一条已存记录」，与 `split` 互斥。
- **计算模式**：校验调用只读的 `FederatedSplitService.prepare(base, settings)`，返回各客户端的
  成员数、标签范围和 val/test 计数，不写库，也不生成种子。保存时在实验的同一事务里按
  `content_hash` 查找或创建 `auto:<content_hash 前 16 位>` 记录，再把记录 id 写入实验
  （`experiments.federated_split_id` 和 `validated_inputs.federated_split_id`）。
- **旧写法**：草稿里的 `batteryland.federated_split` 和提交字段 `federated_split_id` 仍然可用；
  这类草稿的打开、校验、保存和启动不变，回执仍是 `{"federated_id": ...}`。旧记录通过
  `GET /api/v1/federated-splits/{id}` 和成员接口仍可读，不再提供列表、创建和删除。
  只有按记录中的基础划分和设置调用预览、重算出的 `content_hash` 与原记录一致时，编辑器才提供
  显式的「改为平台生成的划分」动作；否则保留旧引用。
- **初始模型可选**：绑定一个已有的权重包时，第一轮从它开始；不绑定时随机初始化。
- **校验**检查设置合法、基础划分可用、算法已注册、策略参数符合 schema、轮数和本地轮数为正整数、
  绑定权重与模型定义匹配。问题以 `federated_*` limitation code 返回，不改变普通训练的行为。
- **提交**时平台为每个客户端生成划分文件，准备数据目录和标签，写入算法和轮数参数，然后像普通
  训练一样启动。

声明的形状：

```yaml
batteryland:
  name: CALCE 联邦实验
  split: {id: 6f1c5c1e-…, version: 2}     # 基础划分，含义与普通实验相同
  federated:                               # 平台生成的划分
    method: dirichlet                      # random | by_dataset | by_dataset_ratio | dirichlet
    client_count: 4                        # random/dirichlet 必填；by_dataset* 可选
    alpha: 0.5                             # 仅 dirichlet
    # ratio: 0.8                           # 仅 by_dataset_ratio
    seed: 42                               # 必填，0..2^32-1
  checkpoint: 0b3e…                        # 可选，不变
task:
  type: BatteryLifeFederated
  params:
    strategy: {name: fedprox, parameters: {mu: 0.1}}
    rounds: 20
    local_epochs: 1
```

```yaml
mate:
  seed: 7
  device: auto
  experiment: federated-demo
  epochs: 1          # 用户值；prepare 会强制改成 local_epochs
datafactory: ...      # BatteryLifeDatasetFactory，dataset 与基础划分一致
# model / optimizer / scheduler / loss / metric / validate 与普通训练相同
```

`GET /api/v1/training/tasks` 为联邦任务返回 `kind: federated`、任务参数 schema、平台声明的
`envelope`（含 `batteryland.federated` 的 JSON Schema），以及 `federated.runner` 和每个策略的
`parameters` schema；没有联邦能力的 provider 不列出该任务。
`POST /api/v1/training/validation` 与 `/api/v1/validated-experiments` 在计算模式下接受
`split_id` + `split_version`（基础划分），并从 YAML 读取设置；在校验结果的 `federated` 里返回
摘要。回执的 `split_ref` 增加第三种形状：

```json
{"federated": {
  "base_split": {"id": "…", "version": 2},
  "settings_sha256": "<sha256 of canonical {v:1,method,client_count,ratio,alpha,seed}>",
  "content_hash": "<sha256 of canonical {v:1,base_split,settings,payload}>"
}}
```

旧的 `{"id", "version"}`（普通划分）和 `{"federated_id": ...}`（已存联邦划分）回执继续有效。

## 执行与结果收集

- **进程内 runner** 仍是默认路径。它按两个插件接口组合：
  `context = server.client_context(state, name)` → `client.start(...)` →
  `trainer.train(session.objective)` → `client.finish(...)`，评估直接调用运行器自己的评估器。
  它和远程客户端走同一套策略代码，只是本地训练不经过 HTTP。
- `prepare` 把联邦划分写成每个客户端一份 provider 划分文档（共享 val/test 也附在客户端文档里），
  另写共享的 `val.json`、`test.json` 和 `federated.json` v1；绑定权重写入 `initial_weights`，
  并保持其文件身份。`spawn` 对这个任务启动 `providers/deeplatform/federated/runner.py`，
  仍由同一个进程监督器写 `console.log`、处理停止信号。
- 结构校验桥在解释器内用和 runner 相同的注册函数安装 `BatteryLifeFederated`，provider 的任务表
  保持不变。
- 每轮一条 `metrics.jsonl`（`epoch` = 轮次）。结果收集把 `checkpoint/best` 和
  `checkpoint/last` 分别登记为权重包（中文名区分“最佳轮次”和“最后一轮”），
  `federated_clients.json` 作为普通产物登记；默认结果取最后一轮，`best_epoch` 保留验证最佳轮次，
  `selected_epoch` 为默认结果轮次；调度器的训练进度按已完成轮数 / 总轮数报告。
- 显式启用房间模式时，平台的联邦实验使用受监督的房间控制进程启动本机客户端，客户端加入房间、
  按轮训练并上传；独立服务端负责聚合和结果。进程内 runner 保留为默认路径。

## 界面

- **新建实验**：直接编辑 YAML，`batteryland.split` 选择基础划分，`batteryland.federated` 写划分设置，
  `task.params` 设置算法、轮数和每轮本地训练轮数；可选的初始权重写入 `batteryland.checkpoint`。
  参数以 provider 声明的 schema 为准：FedAvg 没有参数，FedProx 填 `mu`，FedOpt 和 SCAFFOLD
  填各自的服务器参数。编辑器从平台声明得到补全、悬停和行内检查；基础划分和设置有效时调用预览。
- **实验详情**：划分摘要（基础划分和版本、方法、客户端数量、ratio/alpha、种子、content_hash 前缀）
  和各客户端成员，以及按轮次的指标曲线、最佳轮次和最后一轮的各客户端指标。
- **权重页**：联邦实验产出的权重包和其他权重一样列出。

不再有「联邦划分」页面；侧栏和路由均已移除，也没有手工创建或管理联邦划分的入口。

## 项目布局与测试

```
src/batteryland_federated/                 # uv 工作区成员，同时是包目录（命名空间包）
  pyproject.toml
  contract.py                              # 两个插件接口和共享记录
  signature.py                             # 模型签名、比较、指纹
  parameters.py                            # safetensors 编解码、有限值、上下文编码
  protocol.py                              # 客户端侧的线协议模型
  strategies/                              # 四种算法，服务端/客户端半边分文件
  client/session.py                        # httpx 客户端库、轮次历史和 on_round 回调
  client/summary.py                        # federated-client.json 的本地摘要写入
src/batteryland/providers/deeplatform/federated/
  base.py                                  # 共享的配置加载、数据工厂、LocalTrainer
  client.py                                # LocalWorker 和 FederatedClientTask
  connection.py                            # runner 与客户端任务之间的连接设置
  runner.py                                # 进程内模式 / 客户端模式
  registry.py                              # 两种任务的安装函数
  room/
    room_controller.py                     # 房间生命周期、信号、客户端监督与失败清理
    room_contract.py                       # 房间计划、异常类型与产物名称
    room_preparation.py                    # 核对配置、准备客户端目录与初始模型
    room_model.py                          # 模型桥接、签名与权重校验
    room_results.py                        # 逐轮指标、最终权重和客户端摘要归档
    operator.py                            # 操作员 HTTP 协议
src/batteryland/providers/deeplatform/
  operations.py                            # API 与校验桥共用的操作名
  execution/
    coordinator.py                         # 准备实验、选择进程内或房间入口并启动
    federated_inputs.py                    # 客户端和共享划分、federated.json
tests/unit/test_federated_{signature,parameters,strategies,client_summary,client_mode}.py
tests/unit/test_federated_platform.py             # 划分声明、规范化、哈希与回执
tests/integration/test_federated_client.py        # MockTransport 脚本化假服务端
tests/integration/test_federated_computed_experiment.py # 计算模式校验、保存与启动
tests/integration/test_federated_splits_api.py    # 预览、按 id 读取与成员接口
tests/integration/test_federated_workflow.py      # 引用已存记录的旧草稿流程
tests/training/test_federated_client_real_run.py  # 真实服务端 + 两个真实客户端
tests/training/test_federated_platform_real_run.py # 计算模式的平台 GPU 验收
tests/training/test_federated_room_platform_real_run.py # 从平台提交到最后权重归档
tests/architecture/test_federated_project.py
```

- `batteryland_federated` 不导入 `batteryland`；平台只在 `providers/deeplatform/federated/`
  （含 `room/`）的指定适配模块使用客户端库，具体边界由 `tests/architecture/test_federated_project.py` 检查。
- 单元测试覆盖签名比较、编解码（NumPy，装 torch 时也测 torch 和 bfloat16）、策略数学、
  SCAFFOLD 上下文隔离和 `start`/`finish` 与旧 `client_update` 结果一致；客户端的单元测试还
  覆盖轮次历史、摘要文件、runner 参数与密钥来源、连接设置和任务注册，不需要 torch。
- 客户端集成测试用 `httpx.MockTransport` 模拟加入、任务、模型和上传，让三个不同数据集的
  worker 轮流跑两轮；还覆盖完成/失败结束、上传被拒后重试、认证错误和加入时的模型不一致。
  它不启动真实服务端，也不依赖房间实现。
- 默认路径验收（`tests/training/test_federated_real_run.py` 等）在真实数据和 GPU 上
  验证进程内 runner；直接启动 runner 的测试按生产契约自行准备 workspace：`data/` 成员链接、
  标签目录与合并的 seen/unseen 文件一次就位，`BATTERYLAND_DATA_ROOT` 指向该 workspace。
  `tests/training/test_federated_client_real_run.py` 在测试进程里用 uvicorn 启动真实服务端
  （`BATTERYLAND_SERVER_SRC` 指向服务端源码，默认 `~/code/BatteryLand-server/src`），通过
  操作员接口建房间，再启动两个客户端 runner 子进程；两个客户端分别用密钥文件和
  `BATTERYLAND_FEDERATED_JOIN_SECRET` 加入。算法数学的 torch 版本在
  `tests/training/test_federated_strategies.py` 中由训练解释器执行。

## 阶段

1. **已完成**：独立客户端包；两个插件接口；四种算法的服务端/客户端半边；签名与编解码；
   客户端库；用脚本化假服务端做的集成测试；进程内 runner 改为组合两个接口。
2. **已完成**：`~/code/BatteryLand-server` 的房间、加入凭证、训练许可、超时、聚合、评估、
   操作员端点和结果文件；客户端接入 DeepPlatform 本地训练（`LocalWorker`、客户端模式的
   runner、真实服务端端到端测试）。待办：服务端发布独立协议包后，本仓库的
   `src/batteryland_federated/protocol.py` 改为依赖它。
3. **收尾（F3，已完成 `4ae8f23`）**：显式启用房间模式时，平台的联邦实验由房间控制进程启动
   服务端房间和本机客户端，收集房间结果；进程内 runner 与进程内任务注册保留为默认，之后是否
   退役另行决定。

## 明确不做

- 加密聚合、差分隐私、安全多方计算。
- 不采用 Flower 作为框架；原因见「框架选型」。参考其轮次与评估设计，聚合数值另做对照。
- 在客户端库内实现房间、调度或聚合：这些属于独立服务端项目。
- 按客户端拆分子任务并行训练（多块 GPU 的并行留待以后）。
- 断点续跑：不在本阶段实现。策略接口已经提供 `save_state` / `load_state`，FedOpt 和 SCAFFOLD
  的状态也能完整往返；但续跑还需要平台决定是否允许一次提交复用上一次的执行目录，
  这是执行层和存储层的决定，不是算法层能单方面完成的。
- 多机部署不再是排除项：传输层可替换；服务端项目先做本机/局域网 HTTP，真实分布式客户端
  可以在此之上演进。

## 实现顺序

1. 联邦划分的存储、生成、校验和接口。
2. 策略接口，FedAvg 和 FedProx，联邦训练任务，以及校验和提交。
3. 结果收集和界面。
4. FedOpt、SCAFFOLD（已实现），以及续跑（未实现，原因见上一节）。
5. 独立服务端项目，客户端/服务端插件分离；显式增加房间执行路径，保留进程内 runner。

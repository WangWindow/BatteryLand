# 联邦学习设计

联邦学习的客户端库、线协议、策略和服务端现在都在**同一个项目**里：
`src/batteryland_federated/` 是 uv 工作区成员（命名空间包），同时包含客户端半边和服务端
半边。原先独立的 `BatteryLand-server` 项目已经退役，平台的「联邦学习 → 服务端」页面直接
启动和管理本仓库的服务端进程。每轮客户端各训练 `local_epochs`，运行 `rounds` 轮后结果和
权重属于**最后一轮**。平台上的联邦实验不再有进程内模拟路径，也不再使用「联邦划分」。

## 结论

- **拓扑**：平台负责实验和房间控制进程，服务端负责房间和聚合，客户端进程负责本地数据、
  模型和训练。服务端只认识客户端名称、模型签名、样本数和指标，**从不接触电池或数据集划分**。
- **一个项目**：`src/batteryland_federated/` 同时发布客户端库和服务端；协议模型由两端
  共用，不再需要镜像或对照两个仓库的实现。独立服务端和它的 parity 测试已随退役删除。
- **算法**：FedAvg、FedProx、FedOpt（Adam / 动量 SGD / Yogi / Adagrad 服务器优化器）和
  SCAFFOLD。每种算法在一个文件里同时实现服务端和客户端半边，由
  `strategies/registry.py` 登记名称、参数 JSON Schema 和成对的工厂。
- **通信**：HTTP + Pydantic/OpenAPI 模型，统一信封和错误符号。服务端和客户端只交换
  参数和数字；以后可以替换传输层，不改变算法接口。
- **无状态基础设施**：服务端不连数据库、不占 GPU，房间只在进程内存里，只往自己的产物
  根目录写文件。平台每次启动服务端时在内存里生成令牌，平台关闭服务端也随之停止。

## 项目布局

```text
src/batteryland_federated/            # uv 工作区成员，发行版 batteryland-federated
  contract.py                         # 客户端/服务端策略接口和共享记录
  signature.py                        # 模型签名、比较
  parameters.py                       # safetensors 编解码、有限值、上下文编码
  protocol.py                         # 完整线协议：客户端端点与操作员模型的请求/响应
  strategies/                         # 四种算法，每种文件里同时有服务端和客户端半边
    base.py                           # FedAvg
    fedprox.py / fedopt.py / scaffold.py
    registry.py                       # 名称、参数 Schema、成对工厂
  client/session.py                   # 客户端循环、长轮询、上传、轮次历史
  client/summary.py                   # federated-client.json
  rooms/room.py                       # 房间状态机、加入、轮次、聚合、评估
  rooms/manager.py                    # 进程内房间表和 ServerSettings
  rooms/artifacts.py                  # 房间产物落盘
  rooms/evaluation.py                 # 评估器协议和默认空评估器
  rooms/clock.py
  server/app.py                       # FastAPI 应用
  server/cli.py                       # batteryland-server / python -m 入口
src/batteryland/federated_server/     # 平台托管的服务端进程
  manager.py                          # FederatedServerProcess：启动、探活、停止
  service.py                          # 进程观察 + provider 声明的策略列表
  routes.py                           # /api/v1/federated/server 的状态与启停
src/batteryland/providers/deeplatform/federated/
  runner.py                           # 客户端进程入口（仅客户端模式）
  client.py                           # FederatedClientTask 和 LocalWorker
  base.py                             # 数据工厂、LocalTrainer
  config.py                           # 房间计划与客户端契约的严格解析
  registry.py / support.py            # 任务安装与 provider 能力声明
  room/                               # 平台侧房间控制进程
```

服务端可以用两种等价方式启动：

```bash
python -m batteryland_federated.server
batteryland-server
```

命令行选项：

| 选项 | 说明 |
|---|---|
| `--host` / `--port` | 监听地址和端口；默认 `127.0.0.1:8317`。 |
| `--operator-token` | 操作员 bearer token。不提供时生成一个并只打印一次。 |
| `--artifact-root` | 房间产物根目录。 |
| `--evaluator` | `module:factory` 形式的评估器工厂；默认空评估器。 |
| `--max-poll-seconds` | 客户端任务长轮询的上限，默认 30 秒。 |
| `--ssl-certfile` / `--ssl-keyfile` | 交给 uvicorn 的 TLS 选项。 |

对应的环境变量是 `BATTERYLAND_SERVER_{HOST,PORT,OPERATOR_TOKEN,ARTIFACT_ROOT,EVALUATOR,MAX_POLL_SECONDS,SSL_CERTFILE,SSL_KEYFILE}`。
服务端不读数据库、不导入 torch、不申请 GPU；房间只存在内存里，写入只发生在产物根目录：

```text
<artifact root>/<room>/
  rounds/round-NNNN/model.safetensors   # 每轮聚合后的模型
  rounds.jsonl                          # 每轮客户端/指标记录
  best/model.safetensors                # 评估器选出的最佳轮次（默认等于最后一轮）
  last/model.safetensors                # 最后一轮
  result.json                           # 终态、完成轮数和导出给操作员的结果
```

## 谁做什么

| 角色 | 职责 |
|---|---|
| 服务端 | 创建房间；拥有策略、轮数、`local_epochs` 和客户端数量；在预期数量的客户端加入后开始训练；每轮下发全局模型、收集更新并聚合；训练结束后返回最终模型。只学习客户端名称、模型签名、样本数和指标。 |
| 客户端 | 每个客户端一个本地进程，由房间控制进程启动。用自己的名称加入，用 DeepPlatform 在自己的数据集划分上训练，上传参数、样本数和指标；从不接触其他客户端。 |
| 平台 | 校验和保存联邦实验；实验启动时创建房间；为每个加入的客户端准备私有目录；收集结果；运行服务端进程。 |

通信顺序：

1. **创建房间**：平台把房间设置（策略、轮数、`local_epochs`、预期客户端数）和初始模型
   交给服务端；服务端记录模型签名，返回房间 id 和一次性加入密钥。
2. **加入**：客户端先在平台上选好自己的数据集划分，再用加入密钥、名称和模型签名加入；
   服务端校验后返回策略、轮数和 `local_epochs`。
3. **开始**：加入的客户端达到预期数量后，服务端开始第 1 轮。
4. **每轮**：服务端发出本轮任务；客户端取回全局模型，在自己的数据集划分上训练，上传参数、
   样本数和指标；服务端聚合并进入下一轮。
5. **结束**：服务端留下最终模型；平台取回并归档。

只有参数和数字经过网络。

## 实验文档

```yaml
batteryland:
  name: 联邦演示
  federated:                      # 服务端房间设置
    expected_clients: 2
    rounds: 2
    local_epochs: 1
    strategy: {name: fedavg, parameters: {}}
  # checkpoint: <uuid>           # 可选：初始模型
task:
  type: BatteryLifeFederated      # 不带参数
mate: {...}
datafactory: {...}                # 原样保留
model: {...}
```

规则：

- `batteryland.federated` 在联邦任务上必填，在其他任何任务上都会被拒绝。
- 联邦实验不绑定数据集划分：`batteryland.split` 会被拒绝，`batteryland.federated_split` 已不存在。
- `task.params` 必须缺省或为空对象。
- `expected_clients >= 2`、`rounds >= 1`、`local_epochs >= 1`。
- `strategy` 必须是 provider 声明的策略，参数必须符合该策略的 JSON Schema。
- `checkpoint` 保持可选；绑定后第一轮从该权重开始，不绑定则随机初始化。

校验失败用限制码返回：

| 限制码 | 含义 |
|---|---|
| `federated_unsupported` | 当前 provider 不提供联邦训练运行器。 |
| `federated_settings_missing` | 联邦任务缺少 `batteryland.federated`。 |
| `federated_settings_unexpected` | 非联邦任务写了 `batteryland.federated`。 |
| `federated_parameters_invalid` | 房间设置不是对象、有未知字段，或联邦任务写了 `task.params`。 |
| `federated_strategy_unknown` | 策略名未声明或不是字符串。 |
| `federated_strategy_parameters_invalid` | 策略参数不符合该策略的 Schema。 |
| `federated_rounds_invalid` | 轮数不是正整数。 |
| `federated_local_epochs_invalid` | 每轮本地训练轮数不是正整数。 |
| `federated_expected_clients_invalid` | 客户端数量不是至少 2 的整数。 |
| `federated_split_not_allowed` | 联邦实验写了 `batteryland.split`。 |

校验和保存都不需要划分。校验响应在 `federated` 里带回规范化后的房间设置；写请求体里
没有这个字段。文档没有 `validate` 组件时，客户端在每轮和结束时都不上报评估指标。

**启动就是建房**。准备好的运行目录里有 `config.yaml` 和 `federated.json`；后者是房间计划：

```json
{
  "version": 1,
  "strategy": {"name": "fedavg", "parameters": {}},
  "rounds": 2,
  "local_epochs": 1,
  "expected_clients": 2,
  "initial_weights": null
}
```

平台在准备运行目录时把 `mate.epochs` 设为 `local_epochs`，并写入 `task = {type}`。联邦实验的启动
总会拉起房间控制进程
（`src/batteryland/providers/deeplatform/federated/room/room_controller.py`），并通过它的
环境传入平台管理的服务端地址和操作员令牌。`BATTERYLAND_FEDERATED_SERVER_URL` 和
`BATTERYLAND_FEDERATED_OPERATOR_TOKEN` 只在这个交接里使用，不是用户设置。服务端未运行时，
启动被拒绝为 `provider_unavailable`，消息是
`联邦服务端未启动：请先到 联邦学习 → 服务端 启动服务端`。

## 平台管理的服务端

平台在 `src/batteryland/federated_server/` 里管理一个服务端进程：

- 设置项 `federated_server_host`（默认 `127.0.0.1`）和 `federated_server_port`（默认
  `8317`），可用 `BATTERYLAND_FEDERATED_SERVER_HOST`、`BATTERYLAND_FEDERATED_SERVER_PORT`
  覆盖。
- `start()` 在内存里生成操作员令牌（`secrets.token_urlsafe(32)`），以独立会话运行
  `[sys.executable, -m, batteryland_federated.server, --host, --port, --artifact-root, <数据目录>/federated-server]`，
  把令牌放进子进程的 `BATTERYLAND_SERVER_OPERATOR_TOKEN`，最多等 20 秒让
  `GET /api/v1/operator/rooms` 返回；进程提前退出时状态为 failed，错误里带
  `logs/federated-server.log` 的最后几行。
- `stop()` 向进程组发信号，10 秒后仍未退出则强制杀死。
- 平台关闭时停止服务端。没有任何持久化：平台重启后服务端处于停止状态，原房间也不存在，
  需要重新启动和重新运行实验。

接口都在 `/api/v1/federated/server` 下：

| 方法 | 路径 | 行为 |
|---|---|---|
| GET | `/api/v1/federated/server` | 返回 `FederatedServerStatus`。 |
| POST | `/api/v1/federated/server/start` | 启动并返回 202 和同样的状态。 |
| POST | `/api/v1/federated/server/stop` | 停止并返回 202 和同样的状态。 |

`FederatedServerStatus` 包含 `status`（`stopped` / `starting` / `running` / `failed`）、
`url`、`error`、`rooms` 和 `strategies`。每个房间有 `room_id`、`name`、`status`
（`waiting` / `training` / `completed` / `failed`）、`round`、`rounds`、
`expected_clients`、`joined`、`best_round` 和 `failure`（`join_timeout` /
`too_few_updates` / `aborted` / `error` 与详情）或 null。`strategies` 是 provider 声明的
`{name, description}`。

provider 通过 `TrainingProvider.attach_federated_server` 拿到服务端进程；契约类型是
`batteryland.providers.federated.FederatedServer`。`tests/architecture` 保证插件不导入
服务端管理代码。

## 加入客户端

加入和查询都挂在实验下：

| 方法 | 路径 | 请求 / 响应 |
|---|---|---|
| POST | `/api/v1/validated-experiments/{experiment_id}/federated-clients` | `{name, split_id, split_version}`，202 返回 `FederatedClient {name, dataset {id, version, name}, status, detail}`。 |
| GET | `/api/v1/validated-experiments/{experiment_id}/federated-clients` | `FederatedRoom {room: {id, status, joined, expected_clients, rounds, completed_rounds, error} \| null, join_allowed, join_blocked_reason, clients}`。 |

一次加入要求：实验已启动且是联邦实验、房间正在等待、名称是空闲的普通名称、还有空位
（每个客户端根目录一把锁），并且所选数据集划分能被 provider 按该实验的配置接受。

平台按普通运行的方式准备这个数据集划分（同一工作区、来源白名单和 XQ 原始根目录逻辑），然后
写入客户端的私有目录 `<房间目录>.parent/federated-clients/<name>/`（0700）：

- `config.yaml`：房间配置，其中 `datafactory.params.dataset` 是数据集划分的名称，
  `root_path` 是暂存数据根目录，`split_file` 是 `split.json`，绑定方式与普通运行完全一样；
  不绑定的话，框架构造的数据工厂会回退到 provider 内置划分。
- `split.json`：数据集划分创建时的训练、验证和测试成员列表。
- `federated.json`：客户端契约 `{"version": 1, "client": {"name", "split_file"}}`。
- 最后写 `federated-join.json`：`{"name", "room", "dataset", "environment"}`，其中
  `environment` 是该划分一次普通运行的数据环境。

**加入不写数据库**：房间和客户端状态都从这些文件和房间 `status.json` 读回。

房间控制进程每次轮询都会在客户端根目录下发现新的加入请求，并为每个新请求启动一个
runner，同时写入 `0600` 的加入密钥文件（加入成功或进程退出后删除）。请求数超过
`expected_clients`，或在训练开始后还有请求，都会让本次运行失败。建房时使用计划里的
`rounds`、`local_epochs`、`expected_clients`，固定 `min_updates = expected_clients`、
`max_concurrent = 1`（同一块 GPU 上的客户端依次训练），加入和每轮超时各 3600 秒。初始
模型由训练桥写出（从配置种子初始化，或来自绑定的权重）。控制进程维护 `status.json`：

```json
{
  "pid": 1234, "status": "running", "phase": "waiting",
  "started_at": "…", "joined": 1, "expected_clients": 2,
  "rounds": 2, "completed_rounds": 0, "clients": ["client-1"],
  "room_id": "…", "room_name": "…"
}
```

值变化时重写；失败和中断会带 `error`。上面两个加入查询接口读取它。

## 客户端进程

客户端入口是 `src/batteryland/providers/deeplatform/federated/runner.py`，现在只有客户端
模式，参数为 `--experiment-dir`、`--provider-root`、`--runtime-root`、`--server`、
`--room`、`--client`、`--join-secret-file`（或环境变量
`BATTERYLAND_FEDERATED_JOIN_SECRET`）。启动时它核对 `config.yaml` 的
`datafactory.params.split_file` 是否等于 `federated.json` 里的划分；不一致就拒绝启动，
避免训练到 provider 的内置划分。

`FederatedClientTask` 为自己的划分只建一份数据工厂：训练 loader 拟合标签 scaler，验证和
测试 loader 复用同一组 scaler。每轮它取回全局模型，先在自己的验证和测试列表上评估
（指标名 `val_<name>` / `test_<name>`；配置没有 `validate` 组件时为空），再训练
`local_epochs`，上传参数、样本数和指标 `{loss, val_*, test_*}`。房间完成后取回最终模型
（版本 = `rounds`）并再评估一次；这一步失败不会让客户端会话失败。

每个客户端运行目录写 `federated-client.json`：

```json
{
  "client": "client-1",
  "room": "<room_id>",
  "status": "completed",
  "best_round": 2,
  "rounds_trained": 2,
  "failure": null,
  "detail": "",
  "rounds": [{"round": 1, "samples": 2, "metrics": {"loss": 0.4}, "seconds": 0.3}],
  "final": {"round": 2, "metrics": {"val_mape": 0.19, "test_mape": 0.21}}
}
```

`rounds` 只记录服务端真正接受的轮次；被拒绝后重试的轮次不重复计数。

## 策略

| 策略 | 参数 | 说明 |
|---|---|---|
| `fedavg` | 无 | 按样本数加权平均。 |
| `fedprox` | `mu`（必填，≥ 0） | 本地训练加近端项；服务端仍是 FedAvg。 |
| `fedopt` | `server_optimizer`（`adam` / `sgd` / `yogi` / `adagrad`，默认 `yogi`）、`server_lr`（默认 `0.01`）、`server_beta1`（默认 `0.9`）、`server_beta2`（默认 `0.99`）、`server_tau`（默认 `0.01`） | 把“轮次开始参数 − 加权平均参数”当作伪梯度，用服务器优化器走一步。 |
| `scaffold` | `scaffold_server_lr`（默认 `1.0`） | 每客户端和服务端各维护控制变量；服务端按该步长向客户端均值移动。 |

每个算法的服务端和客户端半边在同一个文件里，`registry.py` 的参数 Schema 同时供服务端
建房校验、平台实验编辑器和 runner 加入握手使用。SCAFFOLD 的本地学习率来自实验配置的优化器。

Flower 不是运行时依赖；`scripts/flower-crosscheck/crosscheck.py` 仍用 Flower 1.45 核对
服务端聚合数值（FedAvg、FedAdagrad 直接比较；FedAdam、FedYogi 与教科书公式和 Flower
实际公式分别核对，约定差异只作信息输出）。

## 结果

房间目录（平台实验目录）里的结果：

- `metrics.jsonl`：每轮一条，`{epoch: r, train: {loss: 客户端 loss 均值}, validation: {客户端 val_* 均值}, test: {…}}`。
  这些数字描述的是**第 r 轮开始时**服务端下发的全局模型（第 1 轮就是初始模型），由每个
  客户端在自己的数据集划分上测量，再对有该项的客户端取算术平均。
- `best_result.json`：`{selection_rule: "last_round", epoch: R, validation_best_round: null, validation, test, test_predictions: []}`，
  指标取**最终模型**的客户端评估均值。
- `federated_clients.json`：`{selection_rule: "last_round", best_round: null, last_round: R, rounds: {best: null, last: {round, clients: [{name, dataset, samples, train: {loss}, evaluation: {validation, test}}]}}}`。
- `checkpoint/last/model.safetensors`：最终模型，登记为权重包。

默认结果是最后一轮；服务端的默认评估器是空的，因为服务端没有数据。没有验证指标时，服务端返回
的 `best_round` 会回退到最后一轮，但它不表示“验证最佳”；平台结果里的 `validation_best_round`
保持 null。训练集只有一块电池时，一个寿命标签、没有方差的 scaler 会让所有评估值正好为 0。

## 界面

侧栏「联邦学习」下有两页：

- **服务端**：显示进程状态、地址、启动/停止按钮、房间列表和可用策略。服务端未运行时，
  联邦实验列表和未启动实验的房间面板都会链接到这里。
- **联邦实验**：联邦实验列表和新建入口。编辑器按 envelope schema 工作：
  `batteryland.federated` 有补全和悬停，策略名来自 provider 声明的策略，参数来自所选策略
  的 Schema；`batteryland.split` 和 `task.params` 会被就地诊断。实验详情页有「房间与客户端」
  面板、加入对话框（客户端名称 + 数据集划分列表中的一项）、按轮次曲线（说明写明
  数字的含义）和最后一轮的每客户端数据表。

所有联邦类型都来自生成的 OpenAPI schema。

## 测试与验收

- `tests/unit/test_federated_*.py`、`tests/integration/test_federated_*.py`：库、服务端、
  客户端、操作员、加入和契约测试；`tests/federated_server_support.py` 是服务端测试的共享
  脚手架。服务端专门的测试是 `tests/unit/test_federated_server_*.py` 和
  `tests/integration/test_federated_server_*.py`。
- `tests/training/test_federated_room_platform_real_run.py` 是端到端验收：平台管理的服务端，
  一个联邦实验，两个客户端分别用 CALCE 和 HNEI 两个数据集划分（各含两块电池）加入，跑两轮并检查结果。
  2026-12-13 在一块 GPU 上通过，耗时 38 秒，验证 MAPE 0.19。
- `tests/training/test_federated_client_real_run.py` 用真实服务端和两个真实客户端 runner；
  `tests/training/test_federated_strategies.py` 在训练解释器里核对算法数学。
- 命令：

```bash
uv run --locked pytest -q --run-training --run-gpu \
  tests/training/test_federated_room_platform_real_run.py \
  tests/training/test_federated_client_real_run.py \
  tests/training/test_federated_strategies.py
```

验收沿用房间的隔离规则：测试只用自己的 `tmp_path` 和工作树，不写用户实例、主检出的
`var/` 或 `/data`，真实数据只读。检查包括两轮进度和最后一轮权重、没有伪装的“验证最佳”、
加入密钥清理、进程组回收，以及服务端没有遗留的等待/训练中房间。

## 边界

- 演示里两个客户端都从同一个 BatteryLand 实例加入。另一台机器上的实例还不能加入：目前
  没有把实验配置和加入密钥交给它的通道。
- 加入和每轮超时都是一小时。
- 结果是最后一轮，不是验证集最优；默认评估器不产生验证指标。
- 同一块 GPU 上的客户端依次训练（`max_concurrent = 1`）。
- 房间只在服务端内存里，服务端重启后丢失；平台重启后服务端停止，需要重新启动并重跑实验。
- 按设计没有持久化、账号、队列或容灾冗余；加密聚合、差分隐私和安全多方计算也不做。
- 每个客户端只认识自己的数据集划分；平台只在加入请求里记录数据集划分的名称/版本引用，服务端
  只知道客户端，不保存训练数据。

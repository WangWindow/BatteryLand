# 联邦学习

一个实验对应一个房间。实验定义模型和聚合规则，客户端加入时各自选择数据集版本。
工作台在同一台机器上启动独立的客户端进程；聚合服务不读取电池文件。

## 跑一次双客户端演示

完成[安装](../../README.md#快速开始)后，打开「联邦学习 → 联邦实验 → 双客户端演示」。

1. 确认 A、B 的数据。默认选择内置 CALCE 和 HNEI；可以改成其他划分。两份划分不能有重复电池，且各自的训练、验证、测试组都要有成员。
2. 选择 2、3 或 5 轮，点「启动演示」。工作台检查数据和配置，启动或复用聚合服务，提交实验并等待 GPU。
3. 保持页面打开，直到两个客户端加入并跳转至实验详情。若中途离开，在「联邦实验」打开已创建的实验，核对已加入名单后补齐客户端。
4. 查看「房间与客户端」的聚合进度。训练结束后，在「聚合与本地评估」切换轮次或选择「最终全局模型」。

演示使用 DeepPlatform 的 CPMLP，输入取自前 10 圈，每轮本地训练 1 次完整训练集。两个客户端共用一块 GPU，依次训练。聚合服务不占 GPU。

## 如何读结果

| 位置 | 数值的含义 |
| --- | --- |
| 第 N 轮 → 验证集 / 测试集 | 各客户端在本轮训练**开始前**，用刚收到的全局模型评估本地数据 |
| 第 N 轮 → 损失 | 客户端本轮的本地训练损失 |
| 第 N 轮 → 样本 / 权重 | FedAvg 按训练样本数加权模型参数；样本数不等于电池数 |
| 客户端均值 | 对各客户端上报的同名指标取算术平均 |
| 最终全局模型 | 最后一轮**聚合后**，各客户端重新评估同一个模型 |
| 实验结果 → 最终权重 | 本次实验最后一轮的模型包，不按验证分数选轮次 |

例如 A、B 分别上报 90 和 60 个样本，模型参数的权重是 60% 和 40%。两者的 MAPE 均值仍按各 50% 计算。

## 自定义实验

先在「联邦学习 → 服务端」启动聚合服务，再点「新建联邦实验」。下面是配置片段，模型、数据工厂、优化器等沿用编辑器模板：

```yaml
batteryland:
  name: 两客户端寿命预测
  federated:
    expected_clients: 2
    rounds: 2
    local_epochs: 1
    strategy: {name: fedavg, parameters: {}}
task:
  type: BatteryLifeFederated
```

- `expected_clients` 至少为 2，`rounds` 和 `local_epochs` 均为正整数。
- 不填写 `batteryland.split` 或 `task.params`。可用 `batteryland.checkpoint` 指定初始权重。
- 需要验证和测试指标时保留 `validate` 组件。
- 校验配置、保存草稿并提交训练。房间进入等待状态后，点「加入客户端」，逐个填写名称和划分。人数达到设定值后自动开始。

| `strategy.name` | 参数 | 聚合方式 |
| --- | --- | --- |
| `fedavg` | `{}` | 按样本数加权平均 |
| `fedprox` | `mu` 非负 | 本地损失增加近端项，服务端按 FedAvg 聚合 |
| `fedopt` | `server_optimizer` 为 `adam`、`sgd`、`yogi` 或 `adagrad` | 服务端用全局参数与加权平均参数之差更新模型 |
| `scaffold` | `scaffold_server_lr` | 用控制变量校正客户端更新 |

参数默认值和约束见[策略定义](../../src/batteryland_federated/strategies/registry.py)。

## 服务与客户端

工作台默认监听 `:8000`，聚合服务默认监听 `127.0.0.1:8317`。下面是**工作台**接口，路径以 `/api/v1` 开头：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/federated/server` | 查询聚合服务、房间和可用策略 |
| POST | `/federated/server/start`、`/federated/server/stop` | 启停聚合服务 |
| POST | `/training/validation` | 校验 `config_text`，取得 `split_text` 和 `receipt` |
| POST | `/federated/rooms` | 提交 `name`、`config_text`、`split_text` 和 `receipt`，返回实验 ID |
| GET | `/federated/rooms` | 查看实验状态、房间阶段和进度 |
| POST | `/validated-experiments/{id}/federated-clients` | 传入 `name`、`split_id` 和 `split_version` |
| GET | `/validated-experiments/{id}/federated-clients` | 查看 `join_allowed`、拒绝原因、客户端和逐轮指标 |

房间控制进程用操作员令牌建房。客户端进程通过 `--server`、`--room`、`--client` 和 `--join-secret-file` 加入。平台为每个客户端准备私有运行目录，加入后删除密钥文件。操作员令牌由工作台生成，无需写进 `.env`。

每个客户端读取自己的 `config.yaml`、`federated.json` 和 `split.json`。划分文件必须包含 `dataset`、`train`、`val`、`test`，配置引用的划分路径必须与客户端契约一致。聚合服务校验模型签名，接收参数、样本数和指标。

## 运行边界与排查

- 房间在内存中。重启聚合服务不能续训；已归档的轮次和权重仍可在实验详情查看。
- 平台目前只支持同一实例管理的客户端。加入和每轮训练的超时分别为一小时。
- 未建房时先看「调度与资源」和实验运行日志。服务启动失败时查 `var/logs/federated-server.log`。
- 房间目录中的 `metrics.jsonl` 记录逐轮指标，`federated_clients.json` 保存最终评估，`checkpoint/last/model.safetensors` 是最终模型。

## 开发与验收

| 模块 | 入口 |
| --- | --- |
| 演示流程 | [demo.ts](../../src/batteryland_ui/src/features/federated-room/demo.ts) |
| 客户端数据准备 | [federated_clients.py](../../src/batteryland/experiments/federated_clients.py) |
| 房间控制和本地训练 | [DeepPlatform 适配](../../src/batteryland/providers/deeplatform/federated/) |
| 协议、策略与聚合服务 | [batteryland_federated](../../src/batteryland_federated/) |

在仓库根目录用真实数据和 GPU 验收建房、加入、训练及权重登记：

```bash
.venv/bin/python -m pytest -q --run-training --run-gpu \
  tests/training/test_federated_room_platform_real_run.py
```

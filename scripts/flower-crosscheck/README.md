# Flower 服务端聚合交叉校验

这个脚本用 Flower 1.45 的服务端策略核对本仓库
`batteryland_federated.strategies` 的**服务端聚合**数值。Flower 不是项目依赖，
只在这个脚本的临时环境里安装，因此 `pyproject.toml` 和 `uv.lock` 不受影响。

## 检查什么

- 初始全局参数完全相同。
- 4 个客户端，样本数分别为 4、8、15、16；每轮客户端返回**该实现自己的当前全局参数**
  加上固定的 `delta_i(round)`，样本数和 delta 在两边完全一致。
- 5 轮，每轮比较两边聚合后的全局参数。Flower 的节点采样用固定种子，保证重复运行
  的求和顺序一致。
- 算法与映射：
  - `fedavg` → Flower `FedAvg`
  - `fedopt_adam` → Flower `FedAdam`
  - `fedopt_yogi` → Flower `FedYogi`
  - `fedopt_adagrad` → Flower `FedAdagrad`；Flower 的 FedAdagrad 固定
    `beta_1 = 0`，所以本仓库的 `server_beta1` 也取 0。若用项目默认的 0.9，
    比较的是“带动量的 Adagrad”，不是同一个算法。
- 相同超参数：服务端学习率 0.1、`beta_1 = 0.9`、`beta_2 = 0.99`、`tau = 0.001`，
  一阶/二阶矩都从 0 开始。
- 相对差逐元素计算 `|a-b| / max(|a|, |b|, 1e-12)`；脚本会打印每一轮的绝对差和
  相对差。

对比分三类：

1. **直接比较**：FedAvg 和 FedAdagrad 的“本项目 vs Flower”，容差 `1e-5`。
2. **参考比较**（FedAdam / FedYogi）：
   - `textbook_step`：纯 NumPy 的教科书 Kingma–Ba 形式，即本仓库采用的形式：
     `m_t = β1·m + (1−β1)·g`、`v_t = β2·v + (1−β2)·g²`（Yogi 用其符号更新）、
     `m̂ = m_t/(1−β1^t)`、`v̂ = v_t/(1−β2^t)`、`x ← x − η·m̂/(√v̂ + τ)`。
     本项目与它必须一致到 `1e-9` 相对差。
   - `flower_eta_norm_step`：逐行镜像 Flower 1.45 的实际服务端步。FedAdam 用
     `eta_norm = η·√(1−β2^(server_round+1))/(1−β1^(server_round+1))` 乘
     **未校正**的 `m_t/(√v_t + τ)`；FedYogi 用 `η·m_t/(√v_t + τ)` 和未校正的
     `v_t` 符号更新。Flower 与镜像必须一致到 `1e-9` 相对差。
   - “本项目 vs Flower”只作为**信息**输出：它显示两种约定实际产生的差距，不参与
     退出码。
3. 退出码：`0` 表示所有直接比较和参考比较都通过；`1` 表示至少一个必需比较失败。

镜像依据是安装包里的 `flwr/serverapp/strategy/fedadam.py:163-172` 和
`fedyogi.py:154-163`；`flwr/server/strategy/` 下的旧实现（`fedadam.py:154-188`、
`fedyogi.py:154-177`）公式相同。两个参考步都只用 NumPy，不调用策略实现。

脚本直接调用 Flower 策略的 `configure_train` / `aggregate_train`，用合成 Grid 和
手工构造的回复消息驱动；不启动 Flower 的 Simulation Runtime（Ray），也不启动
SuperLink/SuperNode。这样依赖最小，并且比较的确实是 Flower 的聚合代码。

### 实测结果（2026-12-08，Flower 1.45.0）

表中是 5 轮内的最大相对差。直接比较的容差是 `1e-5`，参考比较的容差是 `1e-9`。

| 算法 | 本项目 vs 教科书参考 | Flower vs 镜像公式 | 本项目 vs Flower | 结论 |
|---|---:|---:|---:|---|
| FedAvg | — | — | 2.0e-13 | 直接比较，一致 |
| FedAdagrad | — | — | 2.8e-15 | 直接比较，一致（β1=0 映射） |
| FedAdam | 1.9e-16 | 4.4e-15 | 0.94 | 约定不同，不预期一致 |
| FedYogi | 2.5e-16 | 6.4e-16 | 1.42 | 约定不同，不预期一致 |

FedAvg/FedAdagrad 与 Flower 在机器精度内一致。FedAdam/FedYogi 的“本项目 vs
Flower”差距来自 Flower 1.45 的早期轮次缩放：FedAdam 的 `eta_norm` 指数取
`server_round + 1`（比当前步超前一步），且 `tau` 加在未校正的分母上；FedYogi
直接用未校正的 `m_t`/`v_t`。本项目采用按步数偏差校正的标准形式（Adam 即
Kingma–Ba，Yogi 沿用 FedOpt 参考实现的同一校正方式），和项目文档中的参考实现一致。
两种约定对同一批伪梯度给出不同的前几轮步长，所以这两项本来就不应相等；这不是哪一边
“错了”，脚本也不把信息性的差距当作失败。

## 怎么运行

在仓库根目录：

```bash
uv run --with "flwr[simulation]==1.45.0" --with numpy --with safetensors \
  python scripts/flower-crosscheck/crosscheck.py
```

- `uv run` 会使用本仓库的可编辑安装，`batteryland_federated` 来自 `src/`。
- 第一次运行要把 `flwr[simulation]` 及其依赖拉进 uv 缓存。在一个空的
  `UV_CACHE_DIR` 下实测：61 个包、`du -sh` 436 MiB、约 21 s（spike 报告的数字
  是约 418 MB，口径略有不同）。本次正式运行因为全局 uv 缓存已热，61 个包在 0.6 s
  内安装完成，缓存只增加了约 16.8 MiB。
- 退出码：`0` 表示所有必需比较通过（信息性差距不影响）；`1` 表示至少一个必需
  比较超出容差。
- 可选 pytest（Flower 可导入且显式打开时才运行）：

```bash
uv run --with "flwr[simulation]==1.45.0" --with numpy --with safetensors \
  pytest -q tests/integration/test_flower_crosscheck.py \
  --run-flower-crosscheck -p no:cacheprovider
```

默认测试套件不会导入 Flower；这个用例在未安装 Flower 时跳过。

## 不能检查什么

- **FedProx**：它的服务端半边就是 FedAvg；差异在客户端的近端项。Flower 的
  `FedProx` 只把 `proximal_mu` 放进下发的配置，不替客户端实现近端项，所以这里
  不重复测服务端。
- **SCAFFOLD**：Flower 1.45 没有 SCAFFOLD 策略，没有可对照的实现。
- **FedAdam/FedYogi 的“正确性”**：脚本证明本仓库符合教科书形式、Flower 符合它
  自己的公式；它不能替项目决定应该采用哪种约定。项目选择教科书形式，是因为它
  与文档引用的参考实现和标准优化器一致。
- **Flower 仿真/部署链路**：不启动 Ray、SuperLink、SuperNode、SuperExec，也不
  测试消息序列化、节点采样、传输、重试、超时和故障处理；手工 Grid 只有
  `get_node_ids` 一个方法。
- **客户端代码**：不跑真实本地训练，不上传 safetensors，不涉及 torch、GPU、
  评估、断点续跑或 SCAFFOLD 控制变量。
- **规模**：只用了两个小的 float64 参数数组（`weight` 3×2、`bias` 3），不是
  真实模型；大数组、float32 和数值稳定性不在覆盖范围内。
- **Flower 版本兼容**：脚本 pin 1.45.0，并使用了 `flwr.supercore.task_identity.TaskIdentity`
  来在运行时之外构造 Message；升级 Flower 后这个内部接口可能需要跟着改。

# 联邦房间模式 F3：验收用例

本清单验收的是**显式启用**的房间执行路径，而非将它设为默认。关闭房间模式时，平台继续使用进程内 runner。每轮所有客户端各训练 `local_epochs` 后聚合；完成 `rounds` 轮后，默认结果和权重属于**最后一轮**。Flower 仅用于设计与算法对照。

## 隔离与判定

- 客户端仓库与 `BatteryLand-server` 的测试使用各自的 `tmp_path` 创建运行目录、服务端产物目录和临时端口；不能写用户实例、主检出的 `var/` 或 `/data/BatteryLife_Processed`。真实数据只读。
- 快速测试用假操作员/假进程控制异常顺序；契约测试使用真实服务端 ASGI；至少一次本机 HTTP 真端口贯通；GPU 验收单卡、短时、串行，不与其他 GPU 测试同时运行。
- 创建请求可能已生效而响应丢失时，不得直接重发。加入密钥只在创建响应返回：只能按唯一房间名对账；可确认的未加入孤儿房间可中止，无法确认则失败关闭，不能接管、猜测密钥或中止别人的房间。
- 服务端房间当前只有内存状态。重启后找不到房间时，**本次实验失败**，清理本地客户端，不自动重建或声称断点续跑。服务器持久化与可选验证评估、提前停止另立阶段。
- 中止时后台磁盘写入可能晚于失败终态，服务器目录里仍有未提交的模型或 `rounds.jsonl` 行；控制器只信房间 API / `result.json` 的 `status`、`completed_rounds` 和 `round_results`，不从裸文件推断成功。
- 结果可用的证据是服务端终态 `completed`、全部客户端正常退出、每轮记录与轮数一致、最后权重可读取、平台结果文件和 `status.json` 按顺序落盘；仅有进程退出码 0 不够。

## 用例矩阵

各项均断言 HTTP/进程状态及平台可见结果，不只检查函数返回值。`P0` 是开放可选房间模式前的门槛。

| 编号 | 层级 | 输入／故障注入 | 必须观察到的结果 | 优先级 |
|---|---|---|---|---|
| F3-01 | 提交／兼容 | 未设置房间开关，提交二客户端两轮配置 | 原 runner 命令、`federated.json` v1 和进程内最后一轮结果不变；不调用建房 | P0 |
| F3-02 | 配置 | 开房间模式但缺 URL 或操作员令牌；非联邦任务也有开关 | 联邦任务建房前明确失败；非联邦任务仍按原方式执行；令牌不进日志／命令行 | P0 |
| F3-03 | 准备 | 同一 `mate.seed`、无绑定权重两次构造模型；有 `.pt` 或 safetensors 绑定权重；结构不符 | 使用训练解释器；相同 seed 的模型一致；绑定模型与客户端签名相符；结构不符不建房且无半截文件 | P0 |
| F3-04 | 客户端目录 | 二客户端名称相同／含路径分隔符，或共享根目录已有状态文件 | 重名在建房前拒绝；运行目录按序号分隔、各有独立 config 与摘要，不以客户端名构造路径、不覆盖主运行目录 | P0 |
| F3-05 | 服务端契约 | 创建→两人用同一房间密钥加入→两轮训练与上传→结果、最后权重 | `rounds=2, local_epochs=1, max_concurrent=1`；轮次 `[1,2]`，完成 2/2；最后权重与平台归档字节相同 | P0 |
| F3-06 | 权限 | 创建后、客户端加入后、异常退出时检查文件与子进程 | 每客户端密钥文件独立且 `0600`，目录私有；加入后删除；成功/中止/失败后没有残留；客户端与桥接子进程环境没有操作员令牌或密钥 | P0 |
| F3-07 | 建房歧义 | HTTP read/write/timeout、响应损坏；列表有唯一未加入同名房间／没有／多个 | 创建最多一次；唯一孤儿可中止并失败；没有或多个时失败关闭，不重试、不误中止其他房间；令牌与密钥不泄露 | P0 |
| F3-08 | 提前退出 | 一个客户端在加入前或第 1 轮非零退出，另一客户端仍运行 | 控制器中止房间并终止／回收同进程组其余客户端；删除密钥；无成功结果，实验失败 | P0 |
| F3-09 | 截止时间 | 未满员至 join timeout；某轮更新不足；达到 `min_updates` | 前两者房间/实验失败且保留失败证据；第三者立即关闭本轮并聚合进入下一轮，不等待轮超时；平台不虚报已完成轮 | P0 |
| F3-10 | 停止与竞态 | 等待加入／训练／聚合或写产物时中止；完成与中止同时发生 | 终态只出现一次；失败不会回写 completed 或启动下一轮；已完成的 abort 409 按真实终态分类；无成功结果误报 | P0 |
| F3-11 | 故障恢复 | 后端重启且控制进程仍在；服务端重启导致 room 404；控制进程 SIGKILL | 原 receipt 能重新观察而不重复建房；服务端丢房或控制进程死亡不误报成功、不无限等待；只清理可证明属于本任务的进程 | P0 |
| F3-12 | 最后一轮 | 服务端默认空评估器使 `best_round` 兜底等于最后一轮 | 平台 `selection_rule=last_round`、`selected_epoch=rounds`、验证最佳为空；只登记 `checkpoint/last`，不伪造最佳、预测或 scaler | P0 |
| F3-13 | 指标与归档 | 两轮结果、轮询重复、失败在第 2 轮、导出缺 scaler | 每完成轮恰一条完整 `metrics.jsonl`，进度单位 round；终态后写成功结果；失败不写成功结果；缺 scaler 导出明确拒绝 | P0 |
| F3-14 | 老结果 | 已保存的旧结果无 `selection_rule`，进程内有 best 与 last | 不改写旧文件；旧投影和权重选择依旧可用，房间模式不改变既有实验 | P0 |
| F3-15 | HTTP 真端口 | 本机 ephemeral port、真实 multipart、长轮询、环境代理指向不可用地址 | 操作员与客户端均能按配置直连；无令牌被送到环境代理；按响应代码分类失败 | P1 |
| F3-16 | GPU 端到端 | 平台提交→独立服务端→两真实客户端共用单卡，`rounds=2,local_epochs=1,max_concurrent=1` | 平台成功、两轮进度、最后权重包、无假验证最佳；密钥清理；服务端无等待／训练中的残留房间 | P0 |
| F3-17 | 配置／算法 | FedAvg、FedProx、FedAdagrad、FedAdam、FedYogi、SCAFFOLD 的参数及有效 `earlystop` 配置 | 房间策略与参数无损传递；本地 `local_epochs` 不等于总轮数；未显式支持的提前停止不会让房间少于 `rounds` 轮 | P0 |
| F3-18 | 协议安全 | 签名不匹配的客户端加入、错轮或重复上传、非有限模型值及指标、错误密钥 | 按协议返回 401/409/422 或模型不匹配错误；拒绝记录与许可释放准确，不污染最终权重；错误与日志不含凭证 | P0 |
| F3-19 | 结果故障 | 服务端已完成但下载最后权重失败、权重损坏或本地写盘失败 | 不写成功 `status.json`／`best_result.json`，不把初始权重当最后权重；留下可对账的房间 id 与失败证据 | P0 |
| F3-20 | 客户端明细 | 两客户端最后一轮摘要含不同样本数及训练损失 | `federated_clients.json` 的 `rounds.last.clients` 与已接纳上传一致；无共享评估时 `evaluation` 留空、`rounds.best` 为空，不从服务器总样本数伪造每客户端样本数 | P1 |

## 验收步骤与证据

先跑各改动文件附近的单元测试（包括负例），再跑真实服务端 ASGI 契约和本机 HTTP 进程测试；最后仅在 GPU 空闲时串行运行 F3 真训练及已有进程内真训练的短时回归。记录每条命令的退出码、通过／跳过数、测试日志路径和当时的 Git diff；**只读**打开失败报告后再修改。服务端的中止竞态修复与客户端房间接线必须在同一轮验收里实际使用，不能只依赖历史报告。完成前检查无越权产物、无令牌/密钥泄露、不影响旧实验文件；未覆盖的故障（例如强制杀死进程后无法运行 `finally`）必须列为已知边界，不能计为“恢复成功”。

在客户端仓库根目录，用隔离的 pytest 临时目录执行针对性测试：

```bash
uv run pytest -q tests/unit/test_federated_room_controller.py tests/unit/test_federated_room_spawn.py tests/unit/test_federated_room_model.py tests/unit/test_federated_operator.py
uv run pytest -q tests/integration/test_federated_operator_contract.py tests/integration/test_federated_operator_localhost.py tests/integration/test_federated_client.py tests/integration/test_federated_workflow.py
```

`test_federated_operator_localhost.py` 同时验证本机真 HTTP 与服务端重启后等待房间返回 404；
控制器的 404 失败关闭与房间未重建由控制器单测断言。客户端明细 UI 解析另用
`src/batteryland_ui` 下的 `bun run test -- tests/federated.test.ts` 检查。
无 scaler 的房间权重不能直接导出 ONNX；用
`uv run pytest -q --run-training tests/training/test_model_export.py -k weights_only_room_checkpoint_refuses_export_without_scaler`
验证明确拒绝（该用例不需要 GPU）。

在独立服务端仓库根目录（先把 `CLIENT_WORKTREE` 设为客户端工作树的绝对路径）：

```bash
BATTERYLAND_CLIENT_SRC="$CLIENT_WORKTREE/src" \
uv run pytest -q tests/unit/test_rooms.py tests/unit/test_parity.py tests/unit/test_strategies.py tests/integration/test_app.py tests/integration/test_real_client.py
```

仅在该工作树已初始化 `src/deeplatform` 且训练解释器可用时，按顺序**一次只运行一条** GPU 命令；示例路径按实际工作树修改：

```bash
BATTERYLAND_SERVER_SRC="$HOME/code/BatteryLand-server/src" \
BATTERYLAND_TRAINING_PYTHON="$HOME/code/BatteryLand/.venv-training/bin/python" \
uv run pytest -q --run-training --run-gpu tests/training/test_federated_room_platform_real_run.py
uv run pytest -q --run-training --run-gpu tests/training/test_federated_real_run.py -k tiny_fedavg
```

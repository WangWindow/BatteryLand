# 任务调度器

调度器只管理当前这一台机器，运行在后端进程内。核心只认识资源请求、分配、作业记录和执行器；
持久化由 `scheduler/store.py` 和业务适配器完成。HTTP 路由位于 `api/scheduler_routes.py`，
是调度器唯一的传输适配层。

## 模块划分

```text
src/batteryland/
  scheduler/                 独立命名空间包，只依赖 common、app.config、db
    contract.py              记录、事件和协议
    states.py                作业种类、状态和标签
    view.py                  作业展示、实时进度策略和 last_action 文本
    planning.py              纯函数准入规划
    resources.py             psutil / NVML 资源探测
    processes.py             单后端运行时文件锁
    store.py                 节点心跳 + 按作业类型分派的 JobStore
    core.py                  tick 循环；也向组合根导出具体实现
  experiments/training/
    training_store.py        executions 表的 JobBackend（认领令牌、回执、状态）
    training_executor.py     训练进程启动、观察、停止和结果收集
  app/composition.py         生产和测试共用的调度器装配
  datasets/batteries/pipeline/jobs.py  分析索引的 JobBackend 和 JobExecutor
  api/scheduler_routes.py    /scheduler/* 与 /jobs/analysis-index* HTTP 适配
```

`scheduler` 不导入 `experiments`、`datasets`、`analysis`、`api` 或 `app.container`；反向导入只允许
`batteryland.scheduler.contract`、`batteryland.scheduler.core` 和 `batteryland.scheduler.states`，由
`tests/architecture/test_scheduler_boundary.py` 保证。

## 资源请求与分配记录

`scheduler/contract.py` 使用普通不可变 dataclass，不依赖 Pydantic 或 ORM：

- `ResourceRequest`：`kind`、`requested_device`（`auto`、`cpu` 或 `cuda:N`）、`slots`、
  `min_free_bytes`、`priority`、`queue_order`。它是队列中的资源需求，不携带数据库标识。
- `Allocation`：`job_id`、`node_id`、`device`、`lease_id`、`granted_at`。`lease_id` 标识一次准入，
  作业存储用它做幂等认领。
- `GpuResources` / `NodeResources`：节点 CPU/内存和每块 GPU 的总量、空闲、已用、利用率、
  进程 PID、槽位总数与已用数。探测不到 NVML 时 GPU 列表为空并给出 `reason`。
- `JobRecord`：核心看到的作业视图，含状态、请求、分配设备、时间、进度、错误、修订号和认领令牌；
  `payload` 留给各作业类型存放自己的数据。
- `JobProgressRecord`、`JobEvent`、`JobObservation`：进度、执行器产生的事件和一次观察结果。
- 状态集合在 `scheduler/states.py`：`LIVE_JOB_STATES`、`ACTIVE_JOB_STATES`、`TERMINAL_JOB_STATES`、`JOB_STATES`。

## 协议

- `JobStore`：核心使用的唯一存储接口。节点心跳、快照、队列、占用量、认领、活动作业、
  事件应用、单作业查询和启动清扫都在这里。
- `JobBackend`：按作业类型拆分的事务存储适配器。`claim` 必须在同一个事务中重新读取活动作业并
  计算占用，不能相信上一次心跳。
- `ResourceProbe`：采样当前机器，返回 `NodeResources`；缺少 GPU 不算失败。
- `JobExecutor`：`launch`、`observe`、`stop`、`collect`、`progress`，以及分析作业使用的
  `pause`、`resume`、`cancel`。执行器返回事件，由存储适配器落库。

`LocalJobStore` 负责节点心跳和 `worker_nodes`/`resource_snapshots` 表，并把其余调用按 `kind`
分派给已注册的 `JobBackend`。因此核心只有一条准入/观察路径，训练和分析索引不是两个调度器。

## 准入规则

1. 队列按 `priority`、`queue_order`、创建时间和 ID 排序；当前训练和分析都使用 0 优先级，
   训练沿用 experiments 的 `queue_order`，分析索引排在训练之后。
2. GPU 请求只在采样空闲内存不小于“规划下限与请求下限的较大值”、且本 pass 账本中该 GPU 的
   已占槽位加请求槽位不超过每卡上限时准入。`auto` 选择空闲显存最多的 GPU，平局取最小逻辑序号；
   `cuda:N` 不会被改派。
3. 放不下的请求直接跳过，不阻塞后面的请求；同一 pass 中先准入的请求立即占用账本槽位。
4. CPU 请求使用独立 CPU 槽位池（默认 1 个），所以分析索引在没有 GPU 空闲时也能启动。
5. 所有作业都经过同一个规划器。规划结果只是建议；`claim` 在事务中按持久化的活动作业重新计数，
   竞争失败只会跳过该候选。
6. 没有抢占、预测、公平份额、回填或迁移。运行中的作业一直占用设备，直到执行器报告终态。

## 状态机

训练作业（`experiments` 表和 `executions` 表，状态规则在 `experiments/records/states.py`）：

```text
draft -> queued -> starting -> running -> succeeded / failed
                         \-> stopping -> stopped
                         \-> needs_reconciliation -> running / stopping / 终态
```

认领时 `queued -> starting`；执行器收到进程回执后 `starting -> running`；停止请求由
`validated-experiments` 触发，核心观察时按 interrupt → terminate → kill 分阶段调用执行器。
训练执行器只负责进程身份、回执、输出收集和结果导入，不直接改调度器的通用状态。

分析索引（`jobs` 表）：

```text
queued -> starting -> running -> succeeded / failed
   ^          |          |
   |          v          v
 paused <-（操作员）-> queued / cancelled
```

暂停/继续/取消由 HTTP 调用核心，核心再调用分析执行器；重启清扫把 `starting/running/pausing`
改为 `paused`，并把分析状态行的 `running` 重新排队。

## 队列清理与历史

`/scheduler/jobs` 是当前队列视图，不是历史。终态项会一直保留到用户主动清理：
`POST /api/v1/scheduler/jobs/clear` 接受 `finished`（仅 `succeeded`）或 `abnormal`
（`failed`、`needs_reconciliation`、`stopped`、`cancelled`），在同一个事务里给两类作业的
队列表打上 `cleared_at`。它只做归档，不删除 `experiments`、`executions`、`jobs` 或分析索引
状态，因此结果、日志、权重和索引状态仍可读取；已归档项不再出现在 `/scheduler/jobs` 和
`/scheduler/queue` 中，重复清理是幂等的。`queued`、`starting`、`running`、`stopping`、
`pausing`、`paused` 永远不会被清理；分析索引的暂停/继续/取消语义不变（归档只发生在终态）。
每次清理都会把分类和两类作业的计数写入只追加的操作日志
（`GET /api/v1/operation-logs`）。操作日志尚无登录，`actor` 为空，之后可以独立清理。

## 新增一种作业

1. 在 `scheduler/contract.py` 之外实现一个 `JobBackend`：定义自己的表/事务、`queued`、`occupancy`、
   `claim`、`active`、`apply_event`、`job/jobs/sweep`。
2. 实现一个 `JobExecutor`：`kind` 与后端一致；`launch` 返回 `started`/`failed` 等事件，
   `observe` 返回事件或诊断信息，`stop` 执行停止。
3. 在 `app/composition.py` 把后端和执行器作为一对登记。`Container` 和测试调用同一个
   `build_scheduler`，无需为测试再维护一份清单。
4. 对外展示时检查 `scheduler/states.py` 的种类及标签、`scheduler/view.py` 的进度与动作文案，
   以及 `api/scheduler_routes.py` 的响应类型。不要把 HTTP 类型带进 `scheduler` 包。
5. 新增持久化作业还要核对表约束及 `LocalJobStore.clear` 的事务归档范围。
   现有清理结果只列出训练与分析索引；扩大存储或接口范围要单独确认。

核心不需要 `if kind == ...` 分支；测试
`tests/integration/test_scheduler_core.py` 用一个假的 `demo` 作业证明了这一点。

## 有意的限制

- 只调度一台机器；没有节点间通信、远程 worker 或分布式锁。
- 后端进程内的调度循环和存储事务即可满足需求；不实现独立的 worker HTTP 协议。
- 没有抢占、公平份额、用户登录或多人配额；使用方只有 BatteryLand 自己。
- 没有跨机器迁移；节点 ID 和运行目录持久化在本机 `data_dir/scheduler/node-id`。
- 资源快照只是准入建议，正确性由事务内的持久化占用复核保证。

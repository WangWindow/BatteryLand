# 后端目录导航

先按业务找目录：数据选取和划分看 `datasets/`，创建实验到导出看 `experiments/`，分析和图表看
`analysis/`。业务目录内按需要使用 `routes.py`（HTTP）、`service.py`（用例）、
`repository.py`（存取）或更准确的文件名，不为形式补层。项目使用 Python 命名空间包，直接从实现模块导入。

## 新功能从哪里加

下表的路径相对 `src/batteryland/`。先找拥有这条业务规则的目录；如果已有服务和路由，通常不用改启动代码。

| 需求 | 先改这里 | 什么时候需要改别处 |
|---|---|---|
| 给划分增加一种查询 | `datasets/splits/service.py` 和 `datasets/splits/routes.py` | 需要新查询才改仓储；沿用 `get_splits`，不再创建服务 |
| 增加独立分析功能 | `analysis/<功能>/`，参考 `analysis/single_model/` | 新服务在 `app/container.py` 按依赖顺序构造，`api/deps.py` 提供类型明确的访问器，新路由登记到 `api/routers.py` |
| 增加一种后台作业 | 在所属业务目录实现 `JobBackend` 和 `JobExecutor` | 在 `app/composition.py` 成对登记，参见[新增一种作业](scheduler.md#新增一种作业) |
| 接入 DeepPlatform 新训练任务 | `providers/deeplatform/constants.py` 的 `TASK_KINDS` 声明是否依赖初始权重、是否仅评估 | 划分适配看 `providers/deeplatform/validation/policy.py`，任务语义用 `tests/unit/test_task_kinds.py` 验证；普通训练任务默认沿用 `train` |
| 接入另一种训练框架 | 实现 [TrainingProvider 协议](../integrations/writing-a-provider.md)，参考 `tests/providers/fake_provider.py` | 用 `BATTERYLAND_PROVIDER` 选择工厂，运行 `tests/contract/test_provider_interface.py` 并补充新实现的集成测试，不在实验服务里按框架名分支 |
| 增加联邦策略 | 另一个工作区成员 `src/batteryland_federated/strategies/` 的实现及 `src/batteryland_federated/strategies/registry.py` | `providers/deeplatform/federated/support.py` 读取参数定义；独立服务端需同步实现并做协议、算法对照，见[联邦学习设计](federated-learning.md) |
| 新增持久化数据 | 所属业务的仓储，`db/contracts.py` 和 `db/unit_of_work.py` | 表结构变化需新迁移和 `db/models.py` 映射；不要修改已经应用的迁移 |

例如给已有划分增加统计查询：在 `SplitService` 写查询，在 `datasets/splits/routes.py` 用
`Depends(get_splits)` 调用它，路径只写 `/{split_id}/statistics`。`/splits` 由该路由提供，
`/api/v1` 由 `api/routers.py` 统一挂载。只有新增 `APIRouter` 时才需要加入 `ROUTERS`。
静态路径放在可能匹配它的动态路径之前。`uv run pytest -q tests/architecture tests/contract/test_api.py`
会检查依赖方向、遗漏或重复的路由和响应契约；新增接口还要写业务测试并[更新前端类型](#更新前端类型)。

### 新服务需要后台资源时

在 `app/container.py` 中按依赖顺序构造服务，直接把依赖传给构造函数。需要启动线程、子进程或持有锁的服务，
要分别处理两种退出路径：

- **启动中途失败**：获取资源后立即登记回滚动作，逆序释放已获取的资源。只停止本次启动的工作，
  不删除之前留下的文件，例如导出目录中的 `.work`。
- **正常关闭**：在 `Container.close()` 中安排释放顺序。即使某个服务关闭时报错，仍要停止其他工作、
  释放数据库连接和运行目录锁。不要为关闭一个从未使用的按需服务而先创建它。

周期性任务复用 `api/app.py` 的 `run_periodically`。每个任务单独报告故障，关闭时共用停止信号。
生命周期测试见 `tests/unit/test_container_runtime_pruning.py` 和 `tests/unit/test_periodic_tasks.py`。

## 目录一览

```text
src/batteryland/
  app/              应用外壳：main.py 入口，container.py 构造与释放，composition.py 调度装配，
                    config.py、env_file.py、logging_setup.py、doctor.py 部署支撑
  providers/        训练 provider 契约：interface.py、records.py、registry.py、data_formats.py、
                    features.py、federated.py
    deeplatform/    DeepPlatform 插件：gateway.py、bridge.py、operations.py、内容清单与任务表；
                    runtime/ 运行时、validation/ 校验、execution/ 执行、federated/（含 room/）联邦、
                    export/ 导出 worker、features/ 特征、runtime_seed/ 种子数据
  datasets/
    assets/         物理数据源和电池文件索引；HTTP 响应模型在 schemas.py
    catalog/        目录同步、文件选择和逻辑数据集；状态查询服务在 service.py
    splits/         版本化划分：resolution.py 解析 manifest 成员，payload.py 构建版本载荷，service.py 用例
    federated/      联邦划分：声明与 JSON Schema、纯生成函数、载荷校验、存储和预览/读取接口
    batteries/      按需电池分析：service.py、routes.py、schemas.py、contract.py；
                    pipeline/ 队列、任务、准备、存储、索引、调度适配和执行；
                    reading/ 读取、归一化、抽稀、增量容量、轨迹、标签和规则；
                    audit/ 概览、核验、分类和交付清单；store/ 仓储、内容、状态、查询和值
  scheduler/        独立调度器包：契约、规划、资源探测、核心 tick、节点/作业存储、统一状态词汇和任务视图
  storage/          数据目录位置登记表、只读报告、声明式清理策略和迁移试运行提案
  audit/            只追加的操作日志：标签、记录助手、仓储、分页服务和 HTTP 接口
  experiments/      配置文档、记录和训练：document/ 解析 YAML、校验绑定、签发回执；
                    records/ 实验、输入、状态存储；training/ 运行门面、校验、执行器和存储适配器；
                    根目录 service.py、routes.py、schemas.py
    components/     组件目录、源码查看、上传、更新、禁用和删除
    results/        日志、指标和结果收集；HTTP 响应模型在 schemas.py
    artifacts/      组件、权重、产物下载和预览；export/ 是 ONNX 打包服务，worker 在 deeplatform 插件内
  analysis/
    domain_shift/   域差异及模型特征提取
    runs/           分析历史：索引和域差异记录的存取、状态映射、重跑和归档；分析索引任务门面在 index_jobs.py
    single_model/   单模型预测分析
  api/              FastAPI 应用：app.py 装配，routers.py 路由注册顺序，service_routes.py 健康检查和
                    UI 静态文件；依赖访问器、公共响应、调度器 HTTP 适配和 OpenAPI 入口
  db/               SQLite 模型、事务、Alembic 迁移、版本文档
  common/           跨功能的错误、序列化、受控文件操作、进程组、训练解释器探测和子进程环境过滤
```

`providers/` 根目录的六个契约模块——`providers/interface.py`、`providers/records.py`、`providers/registry.py`、
`providers/data_formats.py`、`providers/features.py`、`providers/federated.py`——是核心唯一认识的训练接口。
其中 `providers/interface.py` 声明 `TrainingProvider`，`providers/records.py` 定义 `TaskDescriptor`、`Decision`、
`ProviderFacts` 等普通记录，`providers/registry.py` 的 `load_provider(settings)` 按 `BATTERYLAND_PROVIDER`
懒加载 `providers/<name>` 插件。核心服务只接收接口或这些记录；HTTP、回执、磁盘布局和校验结果不随插件
选择改变，核心也不导入 `batteryland.providers.<plugin>`。

`providers/deeplatform/` 是 DeepPlatform 的全部实现：gateway 门面、独立校验桥、内容清单、任务表、
运行时 seed 和 ONNX 导出 worker 都放在一起，因此 bridge 和训练解释器里的路径相对加载保持原样。
DeepPlatform 的适配改动留在这个包；新增 provider 时通过 `providers/registry.py` 已支持的名称或工厂路径加载。

`tests/architecture/test_provider_boundary.py` 检查：核心只能静态导入 `batteryland.providers`
根目录的契约模块，不能导入具体插件（`batteryland.providers.<plugin>`）；provider 及契约也不能反向依赖应用服务、
HTTP 或数据库。只需要字典类型时从 `common/types.py` 导入 `Record`；训练解释器里没有 SQLAlchemy。
解释器探测和子进程环境分别由 `common/training_runtime.py`、`common/environment.py` 提供。
`tests/architecture/test_scheduler_boundary.py` 另有约束：`scheduler/` 只依赖 `common`、`app.config`
和 `db`，不导入 `app/container.py`、`app/composition.py` 或业务包；其他模块反向导入调度器时只能经过
`scheduler.contract`、`scheduler.core` 或纯常量的 `scheduler.states`。任务、实验和分析记录的状态名、
集合与标签都只在 `scheduler.states` 定义一次。

## 共享数据工作区

`experiments/training/workspaces.py` 只计算工作区指纹：指纹覆盖排序后的
`(根别名, 解析后的根路径)`、每个根使用的标签/seen-unseen 目录及其 JSON 内容，以及切分文档的
id、版本和内容哈希；没有描述文件而回退到 provider 自带标签时，用 provider 修订号代表这部分
内容。插件在 `providers/deeplatform/runtime/workspace.py` 中按指纹把 `var/workspaces/<指纹>/`
一次性物化：`data/` 是唯一的电池符号链接池，标签文件夹各复制一次，`seen_unseen_labels/`
还包含派生出的合并文件；创建在锁内完成并通过一次原子改名发布，目录和文件随后置为只读。
provider 的工厂会合并读取标签目录里的每个 `*.json`，所以平台复制整个目录一次，而不是只挑
当前切分数据集相关的文件。
每次使用前都核对清单、链接目标和标签内容与源文件；不一致时拒绝执行并提示删除该目录后重建。
`validation.resolve_resources`（由 `TrainingRunService._resources` 委托）把指纹和路径写进物化记录；
`ExecutionCoordinator.prepare` 在 preflight 前创建/核验它，导出 worker 从进程回执的
`workspace`/`data_source_root` 读取路径。
旧实验没有这些字段时继续使用实验自有的 `workspace/` 和 `data-pool/`，但准备阶段会在 `workspace/data/` 中补齐每个所选成员的链接。没有被引用的旧工作区
暂不自动清理：历史回执没有记录指纹，无法证明删除安全，见[部署](../deployment.md)的后续说明。

## 日志

`app/logging_setup.py` 是唯一安装日志处理器的地方，`init`、`serve` 和 `doctor` 都经过它。日志同时写到
stderr 和 `<data_dir>/logs/backend.log`；文件使用时间戳、级别、logger 名和线程名，单文件 10 MiB
后滚动并保留 `BATTERYLAND_LOG_BACKUPS` 份。`batteryland.*` 按 `BATTERYLAND_LOG_LEVEL` 输出，
第三方 logger 保持 WARNING，`uvicorn.error` 复用同一组处理器，而 `uvicorn.access` 只写 stderr，
这样请求行不会进入可读的日志文件。日志目录无法创建时只在 stderr 提示，服务继续启动。

`serve` 和 `init` 启动时记录一条事实块：Python 版本、平台、本检出的 `git describe`、provider
清单修订号、数据库迁移 head、数据目录、共享工作区数量和大小、provider 的启动维护结果（例如
清理了哪些运行时修订）以及实际日志文件。`doctor` 另外把日志目录和共享工作区作为检查项输出。

## 操作日志

`audit/` 是面向页面的操作审计，不是运行日志。每次成功改变实验、数据集、权重、组件、
调度队列或分析历史的操作，都在同一个工作单元里写一条 `operation_logs` 行；带计数的队列清理等没有现成事务的
HTTP 操作通过 `audit/service.py` 单独写入。记录包含时间、分类、中文动作与摘要、目标类型/ID/名称、
小型 `detail`（修订号、计数、设备、模型类型、文件角色等），不记录配置正文、划分正文或文件内容。
`actor` 目前恒为空，等登录功能出现后再填；日志只追加，可独立清理，不引用或级联任何业务表。
分类标签由 `GET /api/v1/operation-logs/meta` 提供，页面不需要硬编码；列表按时间倒序并支持摘要/
目标名搜索和分类过滤。数据库里的 `operation_logs` 表、`db/contracts.py` 的
`OperationLogRepository` 和 `db/unit_of_work.py` 的 `operation_logs` 属性是这一层的存取边界。

调度器 tick 和目录扫描共用 `api/app.py` 中的 `run_periodically`，各自维护一个 `FailureReporter`。
相同类型和消息的故障首次带完整堆栈记录，
之后最多每十分钟用一条汇总说明已持续多久；第一次恢复也记录一次。不同类型或消息的新故障会
立即重新记录完整堆栈。

## DeepPlatform 接入

`providers/deeplatform/provider_manifest.py` 和 `providers/deeplatform/provider_manifest.json` 是 provider 的
唯一身份来源：清单记录修订号和受控文件的 SHA-256，`DeeplatformGateway.identity()`、`doctor` 和校验桥
都按内容校验，不要求 provider 目录里有 `.git`。升级 provider 后运行
`python -m batteryland.providers.deeplatform.provider_manifest --update` 并提交清单；`--check` 只校验。
基于目录列表的缓存在受控文件路径、大小和修改时间不变时跳过重新哈希。

`providers/deeplatform/gateway.py` 只是插件的门面：它实现 `TrainingProvider`，具体职责在
`providers/deeplatform/runtime/`、`providers/deeplatform/validation/`、
`providers/deeplatform/execution/` 和 `providers/deeplatform/federated/` 下按文件分开。
`providers/deeplatform/runtime/identity.py` 校验 provider 内容；`providers/deeplatform/runtime/seeds.py`
初始化 `<data_dir>/training/plugins/<provider_commit>/` 运行时、在修订号之间沿用上传组件，并在活动运行时就绪后
清理既不是活动修订、也没有被 `validated_inputs.provider_commit` 引用、且不是上一活动修订的旧目录
（活动修订永不删除，清理结果写进启动事实；`.batteryland-active-runtime` 仍是迁移依据）；
`providers/deeplatform/runtime/spec.py` 是 copied/imported/data 目录和本地 seed（来源、目标、覆盖对象、
原因）的唯一声明表；`providers/deeplatform/operations.py` 是 API 与独立校验桥共用的操作名；
`providers/deeplatform/validation/control.py` 跑一次子进程控制请求；`providers/deeplatform/runtime/catalog.py`
管组件目录和上传；`providers/deeplatform/validation/provider_validation.py` 管预热解释器的 schema、
结构校验和 checkpoint 请求；`providers/deeplatform/validation/policy.py` 用一次
`evaluate(config, split, facts)` 决定 split/factory 兼容性，并在进入校验和执行前把已退休的
`BatteryLandBatteryLifeDatasetFactory` 名称改写为 DeepPlatform 的 `BatteryLifeDatasetFactory`；
`providers/deeplatform/execution/coordinator.py` 编排 prepare/spawn；
`providers/deeplatform/execution/preflight.py` 核验权重、划分和文件身份，
`providers/deeplatform/execution/federated_inputs.py` 写出客户端划分和 `federated.json`；
`providers/deeplatform/runtime/workspace.py` 负责共享只读工作区的原子创建和每次使用前的成员/标签核验。

房间模式放在 `providers/deeplatform/federated/room/`：
`providers/deeplatform/federated/room/room_controller.py` 建房、监督客户端并归档结果，
`providers/deeplatform/federated/room/room_preparation.py` 准备客户端目录与初始模型，
`providers/deeplatform/federated/room/room_model.py` 生成和校验初始模型，
`providers/deeplatform/federated/room/room_results.py` 归档逐轮指标与最后权重，
`providers/deeplatform/federated/room/operator.py` 和 `providers/deeplatform/federated/room/join_secret.py`
是操作员协议与按客户端的加入密钥。新运行目录由 bridge 在框架创建后立即改名为 `<时间戳>_<随机串>`，
回执仍以 `directory_ref` 定位旧目录。`providers/deeplatform/bridge.py` 和
`providers/deeplatform/provider_manifest.py` 仍可脱离 API 包运行，bridge 按路径加载
`providers/deeplatform/operations.py` 与 `providers/deeplatform/provider_manifest.py`。平铺的旧运行时布局
会被明确拒绝并提示迁移位置。`providers/deeplatform/constants.py` 的 DeepPlatform 任务表、
`providers/deeplatform/runtime_seed/` 和 `providers/deeplatform/export/worker.py` 也只属于这个插件。

运行时只有一个 BatteryLife 数据工厂：DeepPlatform 的 `BatteryLifeDatasetFactory`。本地 seed 在
autodiscovery 之后用同名子类替换它的注册，使工厂可以接收平台注入的 `split_file`；没有该参数时
行为与 provider 完全一致。`BatteryLifeXQDateset` 由另一个 seed 做同样的注册替换。组件目录由
provider 源码静态扫描生成，因此 seed 不会新增组件，目录里只有 `provider` 和 `uploaded` 两种来源。

## 从哪里读起

- **导入划分**：`datasets/splits/routes.py` → `datasets/splits/service.py`（`datasets/splits/resolution.py`
  解析 manifest 成员，`datasets/splits/payload.py` 构建版本载荷）。物理文件身份和查询在
  `datasets/assets/`。
- **联邦划分**：`datasets/federated/declaration.py` 平台声明 `batteryland.federated` 的 JSON Schema、
  解析与规范化，以及设置/完整身份两种哈希；`schemas.py` 是预览、读取和校验摘要的响应模型。
  `datasets/federated/routes.py` → `datasets/federated/service.py`，只保留预览、按 id 读取和成员接口；
  划分由实验 YAML 的 `batteryland.split` + `batteryland.federated` 在
  `datasets/federated/service.py` 的 `prepare()` 中计算，预览和校验只读且不生成种子。
  `datasets/federated/generation.py` 是只依赖文件名和数据源名称的纯函数，`datasets/federated/validation.py`
  负责载荷校验；标签统计复用 `datasets/batteries/reading/labels.py` 的解析器。
  `execution_binding()` 把不可变的联邦载荷解析成客户端/共享划分文档所需的电池记录、
  数据源和联合 provider 划分。旧的已存记录不再有列表、创建和删除入口。
- **实验输入**：校验、保存和启动都先用 `experiments/document/bindings.py` 检查划分引用的三种形状
  （普通划分、计算模式的基础划分 + 设置、旧草稿的已存联邦划分），核对 YAML 元数据、生成回执里的
  划分引用。三个阶段的失败策略不同：校验可将不可用的联邦划分
  作为限制返回；保存必须验证回执有效期；启动核对已保存内容和当前资源，不会因为排队时间长而拒绝回执。
- **联邦实验**：`experiments/training/federated.py` 按 provider 声明的 JSON Schema 校验策略参数和轮数。
  `providers/deeplatform/federated/` 中，`providers/deeplatform/federated/support.py` 提供任务与策略描述，
  `providers/deeplatform/federated/registry.py` 给校验桥和 runner 注册同一个任务。
  `providers/deeplatform/federated/runner.py` 默认执行进程内轮循环，也可作为单个房间客户端运行。
  启用房间模式后，`providers/deeplatform/federated/room/room_controller.py` 负责建房、监督这些客户端
  并归档结果。详见[联邦学习设计](federated-learning.md)。
- **实验提交**：`experiments/routes.py` → `experiments/service.py`。提交后由
  `scheduler/core.py` 调度，`experiments/training/training_executor.py` 再交给独立训练解释器；
  训练表和回执仍由 `experiments/training/training_store.py` 管理。
- **组件库**：`experiments/components/routes.py` → `experiments/components/service.py`。目录来自 provider
  运行时扫描，生命周期状态（启用、禁用、删除）保存在 `component_states` 表，不重写 provider
  运行时文件。禁用或删除的组件仍会出现在校验结果中并阻止提交；上传组件的删除会移除运行时源码。
- **电池分析**：`datasets/batteries/routes.py` → `datasets/batteries/service.py`（编排）→
  `datasets/batteries/pipeline/preparation.py` / `datasets/batteries/pipeline/storage.py` /
  `datasets/batteries/store/queries.py`，队列和索引任务在 `datasets/batteries/pipeline/queue.py` /
  `datasets/batteries/pipeline/indexing.py`。只读 Worker 在独立子进程解包文件，结果按内容哈希存入
  SQLite；概览、核验和清单由 `datasets/batteries/audit/routes.py` → `datasets/batteries/audit/service.py`
  从同一份结果生成。批量建立索引不再由分析服务直接启动，而是创建 `jobs` 中的
  `analysis_index` 任务，由 `scheduler/core.py` 作为独立 CPU 单槽任务调度；
  `datasets/batteries/pipeline/jobs.py` 是它的存储适配器和执行器，因此重启后仍可恢复。
- **分析记录**：`analysis/runs/routes.py` → `analysis/runs/service.py` → `analysis/runs/repository.py`。
  索引记录关联 `jobs` 并在读取时映射状态/进度、终态时写回结果摘要；域差异记录在
  `analysis/domain_shift/routes.py` 的 `POST /analysis` 经由同一服务保存完整结果。列表/详情/重跑/归档都
  在 `/api/v1/analysis-runs` 下，删除只设置 `archived_at`。
- **模型导出和特征提取**：导出服务在 `experiments/artifacts/export/service.py`，DeepPlatform 的
  worker 在 `providers/deeplatform/export/`；特征提取在 `analysis/domain_shift/model_features.py`，
  经 `providers/features.py` 调用 `providers/deeplatform/features/`。特征缓存构建不写入分析历史。
- **操作日志**：`audit/routes.py` → `audit/service.py` → `audit/repository.py`。业务服务通过
  `audit/record.py` 的 `record_operation(unit, ...)` 在既有事务内写日志；页面读取
  `GET /api/v1/operation-logs` 和 `/meta`。

FastAPI 调用用例服务，服务经仓储访问 SQLite；`db/models.py` 只定义 ORM 映射，不作为 API DTO。
调度器属于后端进程，训练在独立解释器执行。前端只调用公开 HTTP API。

数据库启动时由 `db/database.py` 迁移到 Alembic head，然后由 `db/migrations/integrity.py`
校验迁移文件的 SHA-256。Alembic 只比较 revision id，无法发现已应用迁移文件被改写；
校验表 `migration_checksums` 由数据库初始化器在 Alembic 链之外创建，首次启动记录基线，
之后发现差异会在服务接收请求前拒绝启动并同时给出 revision 与两个哈希值。

训练配置与划分只通过 provider 校验后的 `validated-experiments` 流程保存和排队。
实验详情初次读取完整输入，活跃期间使用 `GET /api/v1/validated-experiments/{id}/status`
轮询设备和执行状态，不重复读取配置、划分或校验回执。
调度器状态、队列、任务和资源分别由 `/scheduler/status`、`/scheduler/queue`、
`/scheduler/jobs` 与 `/scheduler/resources` 提供。分析和训练任务共用 `/scheduler/jobs`
视图和同一个准入核心，但各自有独立的存储适配器和执行器；索引任务通过 `/jobs/analysis-index`
创建、暂停、继续和取消，终态队列项由 `/scheduler/jobs/clear` 归档（只设置 `cleared_at`，
不删除实验或索引记录），清理动作写入操作日志。内部认领和进程事件由本地调度器直接调用服务，
不暴露 worker HTTP 协议。调度器契约、状态机和新增作业类型的步骤见[任务调度器](scheduler.md)。
固定数据源只提供浏览接口，逻辑数据集划分由 `/splits` 管理。

### 执行回执与框架状态

执行回执以 `executions` 行为事实来源。`TrainingRunService.start`（委托 `execution.start`）仍先把
`experiments/<id>/inputs/prepare-receipt.json` 和 `process-receipt.json` 写成写前日志；
`started` 事件应用时，`receipt` 与 `prepare_receipt` 和 `prepared` 在同一事务写入执行行。
读取时 `TrainingRunService` 先看行，只有行里还没有回执时才回退到文件，覆盖 spawn 与事件之间的
窗口；因此状态、停止、产物、观察和结果收集都跟随数据库，文件缺失但行存在的执行仍可附加。
启动时 reconciliation 重新校验文件回执的 manifest、实验/intent 身份、输出目录和配置哈希，
把缺失的行补齐，并在启动事实的 `execution receipts` 行报告补了哪些执行。

执行器的终态来自进程观察，而不是框架持续写入的 `runs/<run>/status.json`。该文件只在进程已经
不存活、且无法从自己的子进程句柄得到退出码时作为补充证据，词表映射如下：

- `completed` → `succeeded`；退出码为 0 时同样直接是 `succeeded`。
- 平台已经请求停止（执行状态为 `stopping`）→ `stopped`，无论 `status.json` 写的是什么。
- 未请求停止时，`failed` 或 `interrupted` → `failed`；非零退出码也映射为 `failed`。
- 没有退出码、也没有可识别的 `status.json` → 不推断终态，保持活动；长期无法确认时由调度器
  记为 `needs_reconciliation`。

### 更新前端类型

API 字段以 FastAPI 生成的 `/openapi.json` 为准。在 `src/batteryland_ui` 运行
`bun run generate:api` 更新前端类型，或运行 `bun run generate:api --check` 检查漂移。
生成不需要启动服务，也不依赖训练环境。

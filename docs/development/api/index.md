# 接口参考

服务默认监听 `127.0.0.1:8000`。表中列出日常定位问题时最常用的只读请求。以下路径相对于启动时打印的服务地址。

| GET 路径 | 内容 |
| --- | --- |
| `/health` | 当前状态、版本和构建标识 |
| `/api/library/catalog` | 数据概览的文件统计和维度 |
| `/api/library/cells` | 以内容摘要去重的电池清单 |
| `/api/library` | 本机实例和数据源列表 |
| `/api/sources/:id/files` | 分组、文件名、寿命标签、选择与检查状态 |
| `/api/sources/:id/inspection-plan` | 跨页分析范围的文件数量、总大小、标签与索引统计 |
| `/api/sources/:id/selection` | 已勾选文件的清单摘要 |
| `/api/sources/:id/selection/cart` | 按文件夹分组的已选文件、重复副本指向与标签冲突 |
| `/api/inspections` | 最近的分析索引任务，当前进程未运行过时为 `null` |
| `/api/datasets` | 数据集版本及划分数 |
| `/api/datasets/:id` | 单个版本的成员、已保存划分和引用数 |
| `/api/datasets/:id/splits/:split` | 规则、实际分配、排除原因与签名 |
| `/api/datasets/merge` | 可合并的已保存划分 |
| `/api/datasets/:id/attributes` | 数据集版本的属性明细 |
| `/api/partitions` | 可用划分、参与成员的记录数、EOL 与已知原始循环号限制 |
| `/api/partitions/:split/sample?size=2&seed=42&repeats=3` | 预览迁移实验实际输入。按各个种子的最大样本量取并集，返回参与训练的不同电芯数 `training`，并计入完整验证和测试组核对观察窗口。只读取索引 |
| `/api/activity` | 可用内存、持久与计算目录、共享文件系统标记、剩余字节数、设备和近期任务 |
| `/api/logs` | 最近 200 条系统日志。仅保留在内存的条目标有 `memoryOnly` |
| `/api/logs/history` | 系统日志历史、跳过的记录数和本次启动后的写入失败数 |
| `/api/logs/events?run=1` | 按运行编号检索持久化事件。最多返回最近 5,000 条 |
| `/api/environments` | 解释器、功能关联、推荐依赖、最近一次软件包操作 |
| `/api/environments/discover` | 查找可登记的解释器路径 |
| `/api/environments/:id/packages` | 已安装软件包和版本 |
| `/api/compute` | BatteryLife 读取环境与信号缓存 |
| `/api/devices` | 可见的 NVIDIA 显卡、显存、利用率和检测问题 |
| `/api/training` | 训练环境、deeplatform 依赖是否齐全、计算设备与缓存 |
| `/api/guide/pages` | 顺序展开的文档目录与全文检索内容 |
| `/api/guide/README.md` | 合并后的离线手册 |
| `/api/components` | 已登记的组件、参数和版本摘要 |
| `/api/studies/options` | 域分析可选的来源与分组 |
| `/api/studies` | 域分析记录及任务状态 |
| `/api/experiments` | 实验方案 |
| `/api/runs` | 运行历史 |
| `/api/runs/:id/events` | 单次运行的事件，支持 `q` 检索和 `before` 翻页 |
| `/api/runs/:id/events/download` | 流式导出运行事件 JSONL |
| `/api/runs/:id/report` | 运行报告 |
| `/api/runs/:id/log?cursor=0` | 实验目录里 `train.log` 的增量，按字节游标续读 |
| `/api/weights` | 可以作为已有权重的训练运行 |
| `/api/models` | 登记的 ONNX、模型检查及导出状态 |
| `/api/activity/status` | 当前计算任务、最近 12 条失败记录与环境操作 |

## 变更数据

`GET /api/library` 的 `windows` 表示运行服务的主机是否为 Windows。`distribution` 区分源码启动（`source`）与独立发行版（`standalone`）。

工作台从 `/api/library` 响应获取 `X-BatteryLand` 绑定值，之后的请求通过 `src/client/api/http.ts` 携带它。持久目录、计算目录或程序构建变化时，旧页面需要重新载入。绑定值用于区分实例，不能代替登录验证。

`POST /api/compute/prepare` 和 `POST /api/training/prepare` 分别检查已关联的读取环境和训练环境。检查不会安装依赖；训练环境会列出缺少的 deeplatform 依赖。缺少关联或训练设备时会返回 409。

## 环境操作

请求结构见 `src/contracts/http/environments.ts`。创建与软件包变更返回 202，查询 `GET /api/environments` 中的 `operation` 查看最终结果。

| 请求 | 操作 |
| --- | --- |
| `POST /api/environments` | 按名称和 Python 版本创建环境，可选功能和 CUDA 构建 |
| `POST /api/environments/register` | 登记可信解释器，读取版本和环境类型 |
| `PUT /api/environments/selection` | 为 `reader` 或 `training` 指定环境，`id` 为 `null` 时解除关联 |
| `GET /api/environments/operations/:id/log?cursor=0` | 最近一次环境操作的输出（uv 的原始输出），按字节游标续读；`active` 表示操作仍在进行 |
| `PATCH /api/environments/:id` | 更改显示名称 |
| `POST /api/environments/:id/packages` | 安装推荐依赖、安装、更新或卸载指定包 |
| `DELETE /api/environments/operations/:id` | 请求取消正在执行的环境操作 |
| `DELETE /api/environments/:id` | 取消外部环境登记。仅对 `canDeleteFiles` 为真的环境使用 `?files=true` 删除目录 |

## 索引与计算

启动分析索引时，客户端先获取 `inspection-plan`，再把同一筛选条件、摘要键和处理方式提交到 `POST /api/sources/:id/inspections`。服务端会重新计算摘要。并发由服务端调度。任务状态中 `workers` 为当次可用的并行上限，`reason` 显示暂缓派发的原因，`inFlight` 为正在处理的文件数，`peakWorkers` 为本次最大同时处理数。范围变化时返回冲突，重新加载清单后再决定要处理哪些文件。

对 `/api/datasets/:id` 和 `/api/datasets/:id/splits/:split`，`PATCH` 携带 `name` 和原名 `previous` 执行重命名，`DELETE` 携带当前签名 `key`。数据集重命名影响所有版本，删除只影响指定版本。先 `POST /api/datasets/:id/partition` 预览规则和成员，创建时将返回的 `parameters` 和 `signature` 提交到 `POST /api/datasets/:id/splits`，更新时对具体划分使用 `PUT` 并附上原签名 `previous`。若签名过期或成员已被引用，返回冲突。

模型评估通过 `GET /api/partitions` 的 `role=validation` 或 `role=test` 指定评估组，同时传 `model`（ONNX 模型 ID）或 `weights`（训练运行 ID）。返回的窗口上限、未知标签数和已知重叠数只对应选定分组。

请求的具体参数和约束以 `src/contracts/http/` 为准。服务端的校验和状态变更分别位于对应模块的路由与业务文件中。

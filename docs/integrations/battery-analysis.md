# 电池分析服务

## 结论

电池详情、数据概览和多曲线对比直接使用平台的电池分析 API。服务按需读取只读的
BatteryLife `.pkl` 文件，在独立子进程中计算一次并写入平台 SQLite；不再需要
`prepare` 命令、旧数据层目录或第二套数据。

## 计算内容

未压缩文件只读取一次：SHA-256 直接对已读入的字节计算，再解包同一份内容。每个文件只解包
一次，同时得到：

- 每个 Cycle 的最大放电/充电容量、首个有效放电容量、额定容量 × SOC 窗口；
- 归一化并按最多 600 点抽稀的退化轨迹；
- 充电/放电协议的阶段数、数值控制项和 C 倍率；
- 质量核验标记（标签、SOC 区间、协议结构与范围）；
- 文件顺序前 100 条 Cycle 的完整性统计和问题示例。

结果按文件内容的 SHA-256 保存，并记录 `schema_version`。旧版本结果被视为未完成，在读取
或建立索引时自动重新分析。

## 按需读取与建立索引

- 打开电池详情、Cycle 采样或增量容量曲线时，API 等待自己的分析任务最多约 20 秒；未完成
  则返回 HTTP 202 `{status: queued|running, battery_id}`，前端轮询。
- 数据概览提供“建立分析索引”：它创建一个持久化的 `analysis_index` 调度任务，批量排队
  所有尚未就绪或已失效的电池，可暂停、继续或取消。暂停只阻止新任务开始，不会中断正在运行的文件；
  取消会清空尚未开始的任务。任务写入 `jobs`，服务重启后由调度器在第一个 tick
  之前扫描：原先处于 `starting`、`running` 或 `pausing` 的任务变为 `paused` 并注明服务
  已重启，遗留的 `running` 电池状态回到 `queued`，操作员可以继续。调度器未运行
  （例如只构建 API 的测试）时，任务保持 `queued`。
- 排队前只比较文件戳和分析版本，不读取分析内容：1,720 块已就绪的电池约 0.1 秒；首次排队
  1,720 块的状态写入合并为批量事务，约 0.7 秒。
- 请求体带 `force: true`（界面上的“重建索引”）时，范围内的全部电池重新分析，结果按内容
  就地替换、不预先删除，任务名为“重建分析索引”；强制标记随任务持久化，重启后继续时只跑剩余部分。
- 每个任务记录自己的进度：`job {total, done, up_to_date}`，`total` 是本次排队的电池数，
  `done` 是其中已完成的（成功或失败），`up_to_date` 是因已是最新而跳过的数量。
- 分析索引是独立的 CPU 单槽任务，不与训练实验共享 GPU 队列或全局顺序，因此可与训练
  任务同时进行。
- 默认同时运行 4 个分析任务，可用环境变量 `BATTERYLAND_ANALYSIS_WORKERS` 调整（Settings
  字段 `analysis_workers`，取值限制为 1–16）。每个任务仍是新的短进程，共用同一个优先级
  队列、去重键和暂停状态；按需请求仍排在批量索引之前。
- 每个 Worker 启动时提高 niceness，并将虚拟内存限制在 8 GiB（受系统硬限制约束）。最坏
  情况下分析池可能预留 N × 8 GiB 虚拟内存，请按机器余量选择 N。超时由 API 杀死整个
  进程组。原始数据目录始终只读。
- 实测吞吐（本机共享环境）：`UL_PUR` 的 10 个小文件，1 个 Worker 约 4.0 文件/s，4 个
  Worker 约 9.5–10.3 文件/s；直接运行单个小文件约 0.2 s、38 MiB 约 0.7 s、111 MiB 约
  2.5 s、431 MiB 约 7.3 s（含进程启动）。大文件并行收益更高。

## 相同副本与去重

Worker 在读取文件时计算 SHA-256。字节完全相同的副本（例如 `total_MICH` 汇总目录）共享
同一条分析结果；请求另一个副本时先检查平台指纹缓存，命中后直接建立链接，不再解包。

- 文件的时间戳/大小/设备/inode 一旦变化，旧链接失效，下次读取重新分析。
- `content_sha256` 可用于前端折叠重复项；`is_duplicate` 表示按“来源名、相对路径”排序后
  前面已有相同内容的副本。
- 质量统计、完整性统计和交付清单按内容去重，每个不同文件只计一次；索引覆盖度仍按全部
  电池计数。

## 数据集描述文件（可选）

数据集根目录的顶层可以放一个 `batteryland.datasets.json`。它属于数据本身：管理员添加新数据集
时，把数据文件夹放到服务器上，并可选地写这个文件；平台只读取和索引，不会写入或上传。
没有这个文件的数据集根目录完全按原有逻辑处理。示例见
[`docs/examples/batteryland.datasets.json`](../examples/batteryland.datasets.json)。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schema` | 整数 | 必需，当前只支持 `1` |
| `name` | 字符串 | 根目录的显示名称 |
| `description` | 字符串 | 根目录说明 |
| `owner` | 字符串 | 数据负责人 |
| `version` | 字符串 | 数据版本，自由文本 |
| `labels` | 字符串 | 寿命标签目录（相对根目录），文件为 provider 的 `<source>_labels.json` 格式 |
| `seen_unseen_labels` | 字符串 | seen/unseen 标签目录（相对根目录），provider 格式 |
| `splits` | 字符串 | 内置切分清单目录（相对根目录），provider 的 `data_split` 格式；存在时替换该根目录的 provider 清单 |
| `datasets` | 对象 | 以文件夹名为键，值为 `{description, category}`；`category` 为自由 JSON 值，供以后筛选 |

规则：

- 只有 `schema` 是必需的，其余字段都可省略；省略的字段继续使用 provider 检出目录的默认值。
- `labels`、`seen_unseen_labels`、`splits` 必须是根目录内的相对路径。绝对路径、`..` 逃逸到
  根目录之外、反斜杠或缺失目录都会被记为问题，并回退到默认值。描述文件不会让扫描失败。
- 数据自带的寿命标签按文件名精确匹配；provider 自带的 Tongji `--N.pkl` → `-#N.pkl` 兼容规则
  只应用于 provider 标签。
- `splits` 目录中的清单替换该根目录的 provider 内置清单；其他根目录不受影响。训练时由切分
  成员所属的根目录决定使用哪个描述文件。
- 未知的顶层键、未知的数据集键和类型错误会出现在 `issues` 中，但已知字段仍然生效。

查看解析结果和问题：

```http
GET /api/v1/dataset-roots
```

```json
{
  "code": 0,
  "message": "ok",
  "data": [
    {
      "root_alias": "battery_life",
      "path": "/data/BatteryLife_Processed",
      "availability": "available",
      "descriptor": {
        "present": true,
        "schema_version": 1,
        "name": "CALCE 处理后的电池数据",
        "description": "…",
        "owner": "数据管理员",
        "version": "2024-06",
        "datasets": [{"name": "CALCE", "description": "…", "category": "public-benchmark"}],
        "issues": []
      }
    }
  ]
}
```

解析后的描述文件按文件戳（设备、inode、大小、mtime、ctime）缓存；文件被替换、修改或删除后，
下一次读取会自动重新解析，和目录扫描检测文件变化的方式一致。每次读取还会重新检查
`labels`、`seen_unseen_labels`、`splits` 是否存在且仍在根目录内，因此先写描述文件、后创建
目录无需重启或改动描述文件。数据自带的标签文件按每个文件的大小和 mtime 检查，管理员修改后
下一次读取即生效；provider 自带标签仍只加载一次。

## 存储

| 表 | 内容 |
| --- | --- |
| `battery_analyses` | 按 `content_sha256` 主键保存摘要、Cycle 数组、轨迹、协议、质量标记和前 100 条完整性结果（`details` JSON），以及有效放电点数 `valid_discharge_points`（迁移 0017 回填，分类接口不再读取 Cycle 数组） |
| `battery_analysis_status` | 每块电池的内容哈希、文件戳和 `queued/running/ready/failed/missing` 状态 |
| `battery_cycle_caches` | 按内容、参数和 Cycle 缓存的采样/增量容量结果 |
| `jobs` | 后台调度任务（当前为 `analysis_index`）：状态、请求范围、`force`（迁移 0016）、进度、错误和时间戳；部分唯一索引保证同时最多一个活动索引任务 |
| `analysis_runs` | 用户可见的分析历史（迁移 0024）：类型、标题、状态、进度、请求参数、结果、摘要、错误、关联调度任务和时间戳；删除只写 `archived_at`，结果和底层数据保留 |

## 接口

所有响应使用平台统一 Envelope；未就绪读取返回 202，错误使用 `DomainError` 错误码。

| 方法/路径 | 响应 |
| --- | --- |
| `GET /api/v1/batteries/analysis` | `{state: idle|running|paused, queued, active, active_files[], workers, total, analyzed, failed, pending, current, error, job}`；`current` 是一个代表性活动任务，`job` 为 `{total, done, up_to_date}` 或 `null` |
| `POST /api/v1/jobs/analysis-index` | 可选 `{source_ids, force}`；202 返回持久化任务；已有活动任务时幂等返回同一个任务 |
| `POST /api/v1/jobs/analysis-index/{id}/pause` / `resume` / `cancel` | 任务；暂停/继续映射到分析服务，取消清空分析队列 |
| `GET /api/v1/scheduler/jobs` | 训练与索引任务合并列表，索引任务含 `force` 和 `progress {analyzed, failed, pending, total, job_total, job_done}` |
| `GET /api/v1/batteries/{id}/analysis` | `{status, battery_id, source_id, file_name, label, content_sha256, cycle_count, cycle_min, cycle_max, first_discharge_ah, nominal_window_ah, metadata, trajectory {cycle, relative}, duplicate_count, error}`；202 `{status: queued|running, battery_id}` |
| `GET /api/v1/batteries/{id}/cycles?start&end` | `{battery_id, start, end, total, number[], discharge_ah[], charge_ah[]}`；202 同上 |
| `GET /api/v1/batteries/{id}/cycles/{cycle}/samples` | 旧详情页同布局的 `{index, number, point_count, sample_indices, duration_min, time_unit, points, features}`；202 |
| `GET /api/v1/batteries/{id}/cycles/{cycle}/incremental-capacity?phase=charge|discharge` | `{index, number, method, charge, discharge}` 或单阶段；202 |
| `GET /api/v1/batteries/classifications?cursor&limit&source_ids` | `{items[], next_cursor}`，`limit` 最大 1000；顺序和重复标记来自只含电池标识与内容哈希的轻量查询，完整行只读取当前页。每行含分类、协议、标记、`charge_rate_in_c`、`discharge_rate_in_c`、`valid_discharge_points`、`is_duplicate` |
| `GET /api/v1/batteries/quality` | `{complete, coverage {analyzed,total,failed,pending}, generated_at, unique_cells, protocol_review_cells, flag_counts, flag_labels, per_source}` |
| `GET /api/v1/batteries/integrity` | `{complete, coverage, window_records: 100, generated_at, summary, per_source}` |
| `GET /api/v1/batteries/delivery-manifest.json` / `.csv` | 覆盖完整时下载旧版列结构的清单；否则 409 并给出仍缺少的电池数量 |

分类行示例：

```json
{
  "battery_id": "…", "source_id": "…", "source_name": "CALB",
  "file_name": "c.pkl", "content_sha256": "…", "is_duplicate": false,
  "label": 50.0, "cycle_count": 1, "cycle_max": 1,
  "first_discharge_ah": 0.238, "nominal_window_ah": 0.4,
  "nominal_capacity_ah": 0.4, "label_beyond_detail": true,
  "categories": {"form_factor": "方形", "cathode": "LFP", "anode": "石墨",
                 "capacity_band": "<0.5 Ah", "charge_protocol": "1 阶段",
                 "charge_control_kind": "未识别数值控制",
                 "discharge_protocol": "1 阶段", "discharge_control_kind": "电压",
                 "soc": "0～100%"},
  "charge_rate_in_c": null, "discharge_rate_in_c": null,
  "protocol": {"charge": {"stage_count": 1, "control_kinds": [], "…": "…"},
               "discharge": {"stage_count": 1, "control_kinds": ["voltage_in_V"], "…": "…"}},
  "flags": ["label_outside_detailed_cycles",
            "charge_protocol_stage_without_numeric_control"],
  "integrity_issues": 0, "valid_discharge_points": 1
}
```

`charge_rate_in_c` / `discharge_rate_in_c` 仅在协议只有一个阶段且该阶段 `rate_in_C` 为有限
正数时给出，否则为 `null`。`valid_discharge_points` 是存储的 Cycle 中放电容量为有限正数的
数量。

## 分析记录

平台把两类用户发起的分析执行记录到 `analysis_runs`，分析页的“分析记录”列表直接读取这里：

- `battery_index`：每次新建分析索引任务（普通索引或重建索引）创建一条记录，标题为
  “分析索引”或“重建分析索引”，参数保存 `source_ids` 和 `force`，并关联返回的调度任务 ID。
  已有活动任务时再次启动会返回同一个任务，因此普通启动复用已关联的记录；重新运行总会创建新记录。
- `domain_shift`：每次成功的 `POST /api/v1/domain-shift/analysis` 创建一条成功记录，保存完整
  请求参数和完整结果，标题由源域、目标域数据集名称组成，摘要来自结果的 `summary`（源域/目标域
  数据集数、特征数和样本数）。分析失败时仍记录一条失败记录并写入错误，然后把原错误继续抛给调用方。
  域差异页面的特征缓存构建（`/api/v1/domain-shift/jobs`）仍由该页面管理，和 `/distribution`
  都不在本记录范围内。

状态为 `queued`、`running`、`paused`、`succeeded`、`failed`、`cancelled`。索引记录在任务运行期间
不复制执行状态：列表和详情读取时从关联的 `jobs` 行取状态、进度（`job_done/job_total`，尚未排队时
回退到 `analyzed/total`）和开始时间，`jobs` 始终是执行事实来源。任务到达终态后，记录把最终状态、
结束时间、错误和结果摘要写回自身，因此调度队列项被清理或服务重启后记录仍然有意义。结果格式为：

```json
{
  "coverage": {"analyzed": 8, "failed": 1, "pending": 0, "total": 9},
  "sources": [
    {"source_id": "…", "name": "CALB", "total": 9, "analyzed": 8, "failed": 1, "pending": 0}
  ],
  "job": {"total": 9, "done": 9}
}
```

服务启动扫描把运行中的索引任务改为暂停时，也会把对应记录改为暂停并写入相同原因；继续任务后
记录重新跟随任务状态。`domain_shift` 记录是同步分析，进度字段保持 0，结果直接保存在 `result`。

| 方法/路径 | 响应 |
| --- | --- |
| `GET /api/v1/analysis-runs?q&kind&state&page&page_size` | 分页列表，按创建时间倒序，排除已归档；条目包含参数和摘要，不包含完整结果 |
| `GET /api/v1/analysis-runs/meta` | `{kinds: [{value, label}], states: [{value, label}]}`，中文标签 |
| `GET /api/v1/analysis-runs/{id}` | 单条记录，包含 `params` 和 `result`；已归档返回 404 |
| `POST /api/v1/analysis-runs/{id}/rerun` | 创建并返回新记录；索引记录按保存的 `source_ids`/`force` 新建调度任务，域差异记录按保存的请求重新计算并写入新结果；重跑失败记录为失败并正常返回 |
| `DELETE /api/v1/analysis-runs/{id}` | 归档，返回 `{id, archived_at}`；列表不再显示、详情返回 404，原结果和底层数据不删除 |

`POST /api/v1/domain-shift/analysis` 的响应额外包含 `analysis_run_id`。运行域差异分析、重新运行分析、
删除分析记录都会写入操作日志的“分析”分类；分析索引的启动和取消仍只记录原有的“调度任务”分类，
不会重复写“分析”日志。

## 统一数据清单

清单在请求时从数据库生成，不写缓存文件。只有当每块电池都有当前版本的就绪分析时
（`coverage.analyzed == total`）才可下载；否则返回 409，并在消息中说明仍缺少多少块电池。
CSV 保持旧版列顺序、UTF-8 BOM 和 CRLF；JSON 保持旧版结构，并按内容哈希去重后稳定排序。

## 已停用的旧数据层

旧数据层静态页面、其 Python 包、`prepare` 命令和旧专用启动脚本已删除。运行数据目录下
原先存放 `catalog.sqlite3`、核验 JSON、清单和轨迹缓存的旧子目录不再被读取，可直接删除。

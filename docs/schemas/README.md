# 捆绑包清单 v1

`bundle-manifest-v1.json` 是[插件系统设计](../architecture/plugin-system.md)第 3.1 节清单的冻结版本，
使用 JSON Schema draft 2020-12。宿主读取清单时不执行任何捆绑包代码。阶段 0 的
`batteryland bundle verify` 和 `batteryland.bundles` 下的模型都以这份文件为准。

## 文件与身份

每个捆绑包目录根部必须有 `manifest.json`。`schema` 固定为 `1`，未来不兼容的改动递增版本号，
不修改 v1。`id` 是全局唯一的反向域名式小写标识（至少两个点分段，例如
`batteryland.visualization`），`version` 是严格的语义化版本。同一个 `id` 可以并存多个版本；
安装表的主键是 `(id, version)`，最多一个版本处于活动状态。

`name`、`description`、`author`、`license` 用于安装页展示；`kind` 是 `capability`（提供能力）或
`pack`（不带后端代码的打包内容，例如以后的语言包）。

## 宿主兼容

`host.api` 是宿主接口范围，阶段 0 的宿主版本是 `1.0.0`。范围支持空格分隔的 AND 和 `||` 分隔的
OR，单个比较符为 `>=`、`>`、`<=`、`<`、`==`、`!=`、`=`、`~`、`^`；版本必须是三段式语义化版本，
`~`/`^` 可以写两段或一段。省略运算符视为 `==`。`host.python` 记录运行时 Python 范围，阶段 0
只记录、不校验。`host.ui` 是界面协议：`ui.mode` 为 `declarative` 时必须写 `declarative-1`，
为 `module` 时必须写 `module-1`，为 `none` 时必须省略。

## 依赖

`requires` 是捆绑包之间的依赖数组，省略等同于空数组。每项有 `id`、`version` 范围，以及可选的
`optional`（默认 `false`）。同一个 `id` 不能重复声明；循环依赖留给安装阶段拒绝，阶段 0 不扫描
传递依赖。

## 权限

`permissions` 的六项都必填，未使用的能力写空值或 `false`，不做隐式默认：

| 字段 | 含义 |
| --- | --- |
| `data_roots` | 数据根能力；目前只允许 `"read"`，空数组表示不访问。 |
| `network` | 允许出站的主机名；空数组表示不联网。 |
| `gpu` | 是否允许向调度器申请 GPU。 |
| `subprocess` | 是否允许通过宿主启动子进程。 |
| `storage_mb` | 私有存储配额，单位 MiB。 |
| `ui_slots` | 允许使用的界面插槽，已知值为 `experiment.detail.actions`、`data.overview.actions`、`weights.detail.actions`、`analysis.page`。 |

`ui.slots` 里使用的每个插槽都必须先出现在 `permissions.ui_slots`；未知插槽由校验器报告为错误。
已知插槽只在一个地方定义：`src/batteryland/bundles/verify.py` 的 `KNOWN_UI_SLOTS`。

## 后端

`backend` 可以省略（纯界面捆绑包）。存在时 `runtime` 与 `entry` 必填：

- `runtime`：`host`（后端进程内登记，仅第一方）、`bundle-env`（独立 worker 环境）或
  `training`（训练解释器）。
- `entry`：`module:factory` 形式；模块部分按捆绑包内的相对文件路径解释，阶段 0 检查文件存在。
- `requirements`：Python 依赖声明字符串数组；`wheelhouse`：可选的 wheel 目录相对路径。
- `routes`：路由数组，`prefix` 以 `/` 开头；阶段 2 实现路由注册后才会挂在
  `/api/v1/bundles/<id><prefix>`，目前没有代码读取它（ONNX 导出保留原路由，见插件系统设计 3.5
  节）；可选的 `openapi` 指向该路由的描述文件。
- `jobs`：作业种类数组，`kind` 使用小写字母、数字和下划线；`device` 可选 `cpu`/`gpu`，
  `timeout_seconds` 可选且至少为 1。
- `analysis_kinds`：分析种类数组，每项有 `kind` 和中文 `title`。
- `settings_schema`：设置 JSON Schema 的相对路径。

## 界面

`ui` 必填，`mode` 是 `declarative`、`module` 或 `none`。页面、导航、插槽和资源都可省略。

- `pages`：每项有 `path`、`title`，可选 `icon`（宿主允许的 lucide 组件名）和 `file`。
  `module` 模式下每个页面必须有 `file`；`declarative` 页面不得有 `file`。
- `nav`：每项有 `group` 与 `path`，由宿主与核心导航合并。
- `slots`：每项有 `slot` 与 `action`；动作名使用小写下划线/点/连字符。可调用动作带 `kind` 与
  `path`，两者必须同时出现：`kind` 当前只有 `"download"`，`path` 以 `/` 开头且不含空白，可含
  `{experiment_id}` 占位符；`label` 可选，缺省时界面显示动作名。清单 JSON Schema 用条件约束表达
  这一配对；能力接口把它们原样下发。
- `assets`：界面资源的相对路径数组，阶段 0 检查文件存在。

`ui.mode` 为 `none` 时不能声明页面、导航、插槽、资源或 `host.ui`。

## 生效方式

`activation` 必填，并且必须与 `backend.runtime`、`ui.mode` 推导结果一致：

| 条件 | 生效方式 |
| --- | --- |
| `backend.runtime` 为 `bundle-env`/`training`，或没有 `backend` | `hot` |
| `backend.runtime` 为 `host`，`ui.mode` 为 `declarative` 或 `none` | `reload` |
| `backend.runtime` 为 `host`，`ui.mode` 为 `module` | `build` |

`hot` 表示启用后刷新页面即可出现，`reload` 表示需要重启后端，`build` 表示构建期组合、需要重新
构建界面（仅第一方开发模式）。管理页只展示推导结果，阶段 0 没有启用动作。

## 完整性与签名

`checksums` 和 `signature` 是可选的根目录文件名。`checksums.json` 是文件相对路径到小写 SHA-256
十六进制的对象；校验器逐项比较摘要，并要求清单覆盖除自身、签名文件和 `__pycache__`/`*.pyc`
之外的所有文件，未覆盖或摘要不符都是错误。没有校验清单只产生警告，本地侧载仍可检查结构。
`signature` 指向签名文件，签名对象是校验清单；阶段 0 只检查文件存在，不验证签名内容。

## 校验与命令

```text
batteryland bundle verify <dir> [--host-api 1.0.0]
batteryland bundle list [--data-dir <dir>] [--json]
```

`verify` 只读取清单、相对路径、校验清单和跨字段规则，成功退出码为 0，有错误为 1。`list` 合并
`installed_bundles` 登记行与 `<data dir>/bundles/<id>/<version>/` 目录，未登记目录的 `origin`
为 `on_disk`，状态为 `unregistered`。HTTP 对应 `GET /api/v1/bundles` 与
`GET /api/v1/bundles/{id}?version=`。

仓库自带的第一方捆绑包位于 `src/batteryland/bundles/first_party/<目录名>/<version>/`
（目录名是 id 的短Slug，如 `onnx_export`、`sample_ui`，以清单 `id` 为准）；后端启动时
同步登记（幂等，不覆盖操作者的启用状态）。`batteryland.onnx-export` 默认启用，
`batteryland.sample-page` 默认停用。阶段 1 的启停与回滚入口是命令行：
`batteryland bundle enable/disable <id>` 与 `batteryland bundle activate <id> <version>`
（激活前重新校验，同一 `id` 只有一个活动版本）。对后端在进程内登记（`runtime: host`）的
第一方捆绑包，`activate` 先要求它满足运行时条件（声明校验清单且校验通过），并把清单摘要与权限
写回登记行；后端重启后按活动行装载对应版本，回滚即 `activate` 旧版本再重启。装载失败不影响
后端启动，对应能力返回 `provider_unavailable`。`--first-party-root` 只供命令行与测试使用：它
登记的目录不会被默认后端装载。

## 待定

阶段 0 只冻结字段和最小规则，以下细节留给后续阶段，不在本版本中假装已经确定：

- `host.python` 的校验时机（使用哪个解释器、是否在安装时解析环境）。
- `wheelhouse` 之外的安装包格式（归档、HTTPS、注册表）与清单内是否需要来源字段。
- `kind: pack` 是否允许后端代码；当前两种 `kind` 都不限制 `backend`。
- `activation: build` 是否应改由显式的 `first_party` 标记驱动；当前用
  `runtime: host` + `ui.mode: module` 推导。
- 语义化范围的预发布版本规则；当前按普通 semver 顺序比较，没有 npm 的“范围需显式包含预发布”
  特例。通配符（`1.x`）和连字符范围（`1.2 - 1.5`）也不支持。
- `checksums.json` 的签名算法、密钥发现和未签名远程安装的拒绝策略。
- `network` 主机名是否允许通配符或端口；当前只接受不含空白字符的字符串。
- 依赖冲突、循环依赖和同一作业/分析/导航路径的全局唯一性检查放在安装阶段。
参考实现是 `tests/fixtures/bundles/hello/`。

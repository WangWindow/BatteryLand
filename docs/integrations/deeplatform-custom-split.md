# BatteryLand 自定义划分训练接入

BatteryLand 从固定版本的 DeepPlatform 子模块加载 `core` 和 runner。默认组件首次使用时复制到
`<data_dir>/training/plugins/<provider_commit>/`。运行时清单记录来源提交和文件哈希。

## 配置与划分

- 调用方仍提交完整 YAML 与 `{ "dataset", "train", "val", "test" }` JSON，不提交本机路径。
- 自定义 BatteryLife 训练使用组件 `BatteryLandBatteryLifeDatasetFactory`。其 `dataset` 必须与划分 JSON 中的
  `dataset` 相同；`split_file` 由后端在执行配置中注入，不能由调用方指定。
- 划分 JSON 只接受四个规定字段；成员必须是无路径的文件名，不能重复或跨分区重叠。
- 执行前，后端将规范化 JSON 写入 `experiments/<experiment_id>/inputs/split.json`，权限设为只读。
  runner、后端校验和数据工厂都使用这份实验级文件，不检查其是否等于内置划分。
- 原有 `BatteryLifeDatasetFactory` 仍可读取随默认组件复制的内置划分，以支持已有配置；新建或自定义划分不依赖它。

## BatteryLifeXQDateset（THCBatteryV2_6）

- 该工厂只接受与 provider 内置划分完全一致的选定 split；BatteryLand 自定义划分会在校验和提交时被拒绝。
- 执行时后端把所选成员平铺到实验 workspace 的 `xq-raw/cells/`，注入 `root_path`，并把 `cache_dir` 固定到
  训练数据目录下可写的 `cache/xq/`。模块级 `RAW_ROOT` 由 runtime seed 通过 `BATTERYLAND_XQ_RAW_ROOT` 覆盖，
  缓存键按解析后的原始文件计算，因此不同实验可以复用观测缓存。
- 结果收集会用 `metrics.jsonl` 和 earlystop 的 `monitor`/`which_is_better` 复算真实最优 epoch；当
  `save_stopping_checkpoint` 覆盖 `best_result.json` 时，仍报告最优 epoch 的指标，并标注预测来自哪个 epoch。

## 文件身份与数据源

划分成员继续使用文件名。解析内置或导入的划分时，若同名候选的内容完全一致，后端自动选择一个稳定的来源。
若内容不同，导入时必须显式指定候选。源目录中的记录和文件不会合并或删除，已保存的划分版本也不会被改写。
如果创建划分时把两个同名电池都选为成员，预览会标记冲突，不会在后台合并不同分组。
首次扫描需要读取同名候选的内容；后续扫描从 `<data_dir>/cache/fingerprints.json` 复用未变更文件的指纹。

默认数据组件仍从项目工作区的 `data` 目录读取文件。训练进程通过 `BATTERYLAND_DATA_ROOT` 指向本次运行选中的
配置数据源；不会要求用户上传或复制原始电池文件。

## 组件库生命周期

- 组件目录由 provider 运行时中的注册声明生成，记录 `scope`、`type`、来源（`provider`、`batteryland`
  本地种子或 `uploaded`）、源码哈希和当前状态。
- 上传组件的源码位于运行时 `components/uploaded/<scope>/`；`PUT /api/v1/components/{scope}/{type}`
  会先按上传同样的规则校验源码，再原子替换原文件，scope/type 变化会被拒绝。
- 禁用和删除状态保存在平台数据库的 `component_states` 表，不修改 provider 源码。禁用组件仍被 provider
  加载，但校验会返回 `component_disabled` 且 `execution_supported` 为 false，提交被拒绝；重新启用后恢复。
- 删除 provider 或 BatteryLand 种子组件只写入墓碑，运行时文件保留，组件以 `deleted` 状态继续列出，
  可再次恢复。删除上传组件会移除其运行时源码并从目录消失；再次上传同 scope/type 会清除墓碑。
- `GET /api/v1/components/{scope}/{type}/source` 返回运行时源码、文件名和 SHA-256；已删除的 provider
  组件从 provider checkout 读取源码。

## 校验热进程

后端启动后会在后台为当前 provider commit 启动一个常驻校验进程（`bridge.py --serve`），不阻塞 HTTP 服务。
该进程只运行在训练解释器内，预热时导入 `torch` 并执行 `autodiscover_components()`，之后每次结构校验直接复用，
因此第二次及后续校验不再重复承担解释器启动和全量组件导入的开销。
校验请求串行执行并带超时；组件上传、provider 版本变化、进程崩溃或超时都会杀掉旧进程并在下次校验时重启，
空闲 10 分钟后自动关闭，下一次校验再按需启动。训练环境缺失时后端仍能正常启动，校验会返回与之前相同的
`provider_unavailable` 提示。

## 运行边界

升级子模块后，新运行时使用独立目录；已上传的组件会复制到新版本，原目录保留。基于旧版本校验的草稿
需重新校验并保存后才能提交，旧实验的执行记录和产物不会被改写。
按旧组件版本登记的权重不会自动归到新组件版本。
## 受管权重与迁移学习

- 权重以 checkpoint bundle 管理：一个目录保存 `model.safetensors`（或运行实际产生的 `model.pth`）、可选的
  `label_scaler` 与 `life_class_scaler`，并记录模型组件、模型配置、来源实验、文件大小和 SHA-256。
- 训练或微调成功后，后端自动为运行目录中的 checkpoint 创建或刷新 bundle；评估运行不产生新的权重 bundle，
  该实验会出现在所绑定 bundle 的引用实验列表中。
- `BatteryLifeFinetune` 与 `BatteryLifeEvaluate` 的实验通过 `checkpoint_id` 绑定 bundle。校验会检查模型结构与权重
  的张量名和形状；评估还要求两个 scaler。提交时后端把 bundle 物化到实验的 `inputs/pretrain/`，注入
  `mate.pretrain_path`，并在执行回执中记录 bundle id 与文件哈希。
- 上传权重时按模型组件去重；同一组件的相同权重会被拒绝。删除 bundle 时，排队或运行中的实验会阻止删除；
  仅被草稿引用时允许删除，草稿随后以 `checkpoint_missing` 校验失败。

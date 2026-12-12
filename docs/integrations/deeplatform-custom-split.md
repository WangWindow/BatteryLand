# BatteryLand 自定义划分训练接入

BatteryLand 从固定内容的 DeepPlatform provider 加载 `core` 和 runner。固定的修订号是
`12fb1951e015a3ee279b4e61778d2e916e762d35`，但后端不再用 git 判断 provider 是否可用，而是读取
提交在 `src/batteryland/providers/deeplatform/provider_manifest.json` 里的内容清单：
修订号加每个受控文件的路径和 SHA-256。因此一个没有 `.git` 目录的普通副本也能通过校验，
provider 目录处于相同内容的另一个提交时也不会被误判为已修改。

默认组件首次使用时复制到 `<data_dir>/training/plugins/<provider_commit>/`。运行时清单记录来源提交和文件哈希。
修订号变化会建立新的运行时目录，旧运行时和其中上传的组件不会被改写。

## Provider 内容校验

受控文件就是平台和训练运行时实际读取的文件：

- `main.py`：每次训练执行的入口。
- `components/`、`task/`、`utils/`、`tools/` 下的 `*.py` 和 `*.json`：复制进项目本地运行时；
  其中 `utils/sync_flat_symlinks.py` 由 BatteryLand 自己的 seed 覆盖，所以不计入 provider 身份。
- `core/`、`frame/` 下的 `*.py`：由校验桥和训练进程直接从 provider 检出目录导入。
- `datasets/batteryLife/{Life labels,seen_unseen_labels,data_split}/` 下的 `*.json`：分析服务、
  内置划分索引器和数据工厂读取的 provider 数据元数据。

这些目录之外的 `examples/`、`tests/`、`configs/` 等文件不参与身份判断。受控目录里的文件缺失、
内容变化或出现额外文件都会被拒绝，错误信息列出前几个路径。缓存使用受控目录的路径、大小和修改时间：
第一次调用需要读取 115 个文件（约 376 KiB），之后只要目录列表不变就只做一次轻量遍历，不再重新哈希。
校验进程（`bridge.py --serve`）预热时也用同一份清单做一次完整校验，不依赖 git。

采用新的 provider 版本时：

1. 更新子模块/检出目录到目标内容；
2. 运行 `python -m batteryland.providers.deeplatform.provider_manifest --update`，并把更新后的
   `provider_manifest.json` 提交到仓库。

`python -m batteryland.providers.deeplatform.provider_manifest --check` 只校验不写文件，内容不一致时以非零状态退出；
`batteryland doctor` 的 `provider identity` 检查使用同一套逻辑。

## 配置与划分

- 调用方仍提交完整 YAML 与 `{ "dataset", "train", "val", "test" }` JSON，不提交本机路径。
- BatteryLife 训练使用 DeepPlatform 的 `BatteryLifeDatasetFactory`。运行时 seed 在 autodiscovery 之后
  用同名子类替换 provider 注册，使其接收平台注入的 `split_file`；组件目录里仍然只有这一个
  DeepPlatform 数据工厂。其 `dataset` 必须与划分 JSON 中的 `dataset` 相同；`split_file` 由后端在执行
  配置中注入，不能由调用方指定。没有 `split_file` 时工厂保持 provider 原来的行为。
- `BatteryLandBatteryLifeDatasetFactory` 已退休。旧草稿中的这个名称会在校验和执行前改写为
  `BatteryLifeDatasetFactory`，用户不需要手动修改；编辑器打开旧草稿时显示 DeepPlatform 的名称，
  下次保存会写回新名称。
- 划分 JSON 只接受四个规定字段；成员必须是无路径的文件名，不能重复或跨分区重叠。
- 执行前，后端将规范化 JSON 写入 `experiments/<experiment_id>/inputs/split.json`，权限设为只读。
  runner、后端校验和数据工厂都使用这份实验级文件，不检查其是否等于内置划分。
- `BatteryLifeDatasetFactory` 同时用于内置划分和自建划分：两者都会注入同一份实验级 split 文件。

## BatteryLifeXQDateset（THCBatteryV2_6）

- 该工厂与 `BatteryLifeDatasetFactory` 一样由平台管理划分：内置划分和 BatteryLand 自建划分都会在执行时
  注入 `split_file`；没有该参数时仍读取 provider 的内置划分记录。
- 执行时后端把所选成员放进数据工作区的 `data/`，并把该工作区注入 `root_path`；BatteryLifeXQDateset 以同一
  工作区为 `RAW_ROOT` 按两级 `*/*.pkl` 读取（旧实验没有共享工作区时仍平铺到实验 workspace 的
  `xq-raw/cells/`）。`cache_dir` 固定到训练数据目录下可写的 `cache/xq/`。模块级 `RAW_ROOT` 由 runtime seed
  通过 `BATTERYLAND_XQ_RAW_ROOT` 覆盖，缓存键按解析后的原始文件计算，因此不同实验可以复用观测缓存。
- 结果收集会用 `metrics.jsonl` 和 earlystop 的 `monitor`/`which_is_better` 复算真实最优 epoch；当
  `save_stopping_checkpoint` 覆盖 `best_result.json` 时，仍报告最优 epoch 的指标，并标注预测来自哪个 epoch。

## 文件身份与数据源

划分成员继续使用文件名。解析内置或导入的划分时，若同名候选的内容完全一致，后端自动选择一个稳定的来源。
若内容不同，导入时必须显式指定候选。源目录中的记录和文件不会合并或删除，已保存的划分版本也不会被改写。
如果创建划分时把两个同名电池都选为成员，预览会标记冲突，不会在后台合并不同分组。
首次扫描需要读取同名候选的内容；后续扫描从 `<data_dir>/cache/fingerprints.json` 复用未变更文件的指纹。

默认数据组件从平台准备的数据工作区的 `data/` 链接池读取文件（工厂的 `root_path` 指向该工作区）；
`BATTERYLAND_DATA_ROOT` 指向本次运行选中的数据源根目录，供其他按数据根读取的组件使用；不会要求用户上传
或复制原始电池文件。

内置划分也不再要求数据根目录必须叫 `BatteryLife_Processed`。每次扫描会对每个已配置的数据根目录读取
provider 的 `datasets/batteryLife/data_split/*.json`：只要该根目录（扫描到的任意层级）存在某个划分的
至少一个成员文件，就登记这个内置划分。只存在部分成员时，划分仍会列出，但 `execution_ready` 为 false，
`resolution` 会准确报告缺失成员；一个成员都不存在的无关目录不会得到内置划分。只有一个根目录匹配时
`source_ref` 仍是 provider 文件相对路径，已有内置划分的稳定 ID 不变；同一划分同时命中多个根目录时，
额外根目录使用 `<root_alias>/<provider 路径>` 作为 `source_ref`，解析成员也会限定在该根目录内，避免
不同目录的同名文件互相混用。

## 组件库生命周期

- 组件目录由 provider 运行时中的注册声明生成，记录 `scope`、`type`、来源（`provider` 或
  `uploaded`）、源码哈希和当前状态。BatteryLand 的运行时 seed 只替换 provider 的注册，不注册新类型，
  因此目录里没有 `origin: batteryland` 的组件。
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

## 任务类型与配置 Schema 接口

后端只维护一张任务语义表（`providers/deeplatform/constants.py`），任务的校验、提交、回执和产物登记都由它决定：

| 任务 | `kind` | `requires_checkpoint` | `evaluation_only` |
| --- | --- | --- | --- |
| `BatteryLifeRun` | `train` | 否 | 否 |
| `BatteryLifeFinetune` | `finetune` | 是 | 否 |
| `LPFT` | `finetune` | 是 | 否 |
| `BatteryLifeEvaluate` | `evaluate` | 是 | 是 |
| 其他已注册任务 | `train`（中立回退） | 否 | 否 |

`GET /api/v1/training/tasks` 返回 provider 运行时中实际注册的每个 `task` 组件（`type` 与组件目录一样使用小写注册名）：

```json
{"type": "lpft", "kind": "finetune", "requires_checkpoint": true,
 "evaluation_only": false,
 "schema": {"scope": "task", "type": "lpft", "module": "task.LPFT",
            "params": [{"name": "lp_epochs", "default": 10, "required": false},
                       {"name": "ft_epochs", "default": 100, "required": false}],
            "required": [], "defaults": {"lp_epochs": 10, "ft_epochs": 100}}}
```

`schema` 是该任务构造函数在 provider 注册目录中的描述（参数、默认值和必填项），不是 JSON Schema。
未知任务默认按普通训练任务处理；如果新增的 provider 任务会读取 `context.pretrain_path`，必须加入任务表。
`tests/unit/test_task_kinds.py` 会扫描 provider 的 `task/` 源码阻止遗漏。

`GET /api/v1/training/config-schema` 返回 provider 的 Draft 7 JSON Schema（`core.config.json_schema.get_json_schema()`），
由当前训练运行时的注册目录生成，因此包含已上传组件，而不是读取 provider 仓库里的静态文件。结果按 provider 提交和训练
解释器身份缓存；上传、更新或删除组件后缓存失效。它适合前端 YAML 编辑器的补全和约束提示，最终仍以运行时结构校验为准。

## 微调变体与预训练权重

`BatteryLifeFinetune` 和 `LPFT` 都通过 `checkpoint_id` 绑定权重 bundle。提交时后端把 bundle 物化到
`inputs/pretrain/`，注入 `mate.pretrain_path`，并在执行回执中记录 bundle id 和每个文件的哈希。
`BatteryLifeEvaluate` 还会要求 `label_scaler` 与 `life_class_scaler`；微调任务只要求 `model.safetensors`。

- **LPFT**：任务参数为 `lp_epochs` 和 `ft_epochs`。它先严格加载 `inputs/pretrain/model.safetensors`，用
  `optimizer_LP`、`scheduler_LP`、`early_stop_LP` 做线性探测，再用 `optimizer_FT`、`scheduler_FT`、`early_stop_FT`
  做完整微调，并在运行目录写入自己的 `label_scaler` 与 `life_class_scaler`。缺失任一命名组件或 `lp_epochs`
  未产生最佳权重时任务会失败，因此草稿必须包含这六个组件。
- **知识蒸馏**：`hook.teacher_capture` 把同一份预训练权重加载为教师，`loss.KDRegularization` 比较教师与学生的
  中间特征。配置示例见 provider 的 `configs/finetune_KD.yaml`；`teacher_capture.params.pretrain_path` 写
  `"@pretrain_path"`，由平台绑定注入。它通常配合 `BatteryLifeFinetune` 使用。
- **L2SP**：`loss.L2SP` 在构造时从 `pretrain_path/model.safetensors` 读取参考权重，并在每次前向中惩罚可训练参数
  相对参考权重的偏移。`lambda_sp` 控制强度，`model` 绑定学生模型。

provider 的优化器 builder 现在支持 `used_parameters` 为层名列表、字符串 `ALL` 或省略；省略时沿用原来的
“只训练 `requires_grad` 参数”行为，`ALL` 表示把全部参数设为可训练。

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

## 模型导出（ONNX）

已完成实验的模型导出不再为每个模型固定输入形状。导出服务先从执行回执定位实验的运行目录，
读取 runner 保存的 `config.yaml`；这里已经包含平台注入的 workspace `root_path`、
`split_file`、`cache_dir` 和实验名称。worker 在同一个训练运行时中重建配置里的 data factory
与 model，取训练划分的一个真实批次，并按 `forward` 的必填位置参数顺序，把批次开头的张量逐个
映射为输入，跳过 `return_embedding` 之类带默认值的开关。因此 `[B, 100, 2, 6, 128]` 的
`THCBatteryV2_6`、`[B, 100, 3, 300]` 的 `CPMLP`/`CPTransformer` 以及之后形状不同的模型都走
同一条路径，不需要模型名或工厂名分支。

- 导出器先使用 `dynamo`，失败时回退 `legacy`；opset 至少 18。所有输入的 batch 轴和输出 batch
  轴都标记为动态。
- 最终 `model.onnx` 会用 ONNX Runtime 在真实示例批次和另一个不同 batch 大小的批次上与 PyTorch
  对比；最大绝对误差和最大相对误差写入 `metadata.json`，校验失败时整个导出失败，不生成归档。
- 只有普通单特征 `StandardScaler`（`with_mean`、`with_std`，并且没有额外拟合属性）会把
  `mean_`/`scale_` 折叠进图。其他 scaler 导出原始模型，`parameters` 与 `attributes` 写进
  `metadata.json`，由使用方完成反标准化；例如 XQ 的 `xq_log_eol_` 和曲线统计参数就是这样保留的。
- 运行目录或 workspace 不可用时，退回旧式显式尺寸：从配置读取
  `early_cycle_threshold` 与 `charge_discharge_len`，按曲线/mask 生成示例。两者都没有时返回
  明确错误，并在消息中带上缺失的运行管线原因。
- 输入、输出名称、形状和 dtype 都来自本次真实示例张量，写入 `metadata.json` 和包内 README；
  包内 `infer.py` 只读 `metadata.json`，不假设某个模型的两个输入。

当前限制：`forward` 的数据输入必须是按 batch 第一维排列的位置张量；模型必须是单输出、每样本
一个值。ONNX 不支持的算子会由 PyTorch/ONNX 导出器抛错，错误信息包含算子名和堆栈；导出包不
重新实现数据预处理，调用方仍须按训练流程准备输入。

导出包结构：

```text
batteryland-export-<experiment>/
  model.onnx              自包含 ONNX 模型
  infer.py                读取 metadata.json 的通用 ONNX Runtime 脚本
  example_input.npz       真实输入数组（以 forward 参数名命名）
  expected_output.npz     参考输出
  metadata.json           输入输出、scaler、导出器、opset、校验误差、校验和
  requirements.txt        numpy / onnxruntime
  README.md               由 metadata 生成
  source/config.yaml      运行配置（含平台注入路径）
  source/<weights>        权重
  source/label_scaler     标签 scaler
  source/life_class_scaler 可选的生命周期分类 scaler
```

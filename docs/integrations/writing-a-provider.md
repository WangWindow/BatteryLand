# 编写训练 provider

本文说明如何为 BatteryLand 新写一个训练 provider 插件。目标是：后端只依赖
`batteryland.providers` 契约，provider 内部的框架、配置格式和进程启动方式全部封在插件里；
DeepPlatform 升级时只维护对应插件，不改核心。

参考实现有两份：

- `src/batteryland/providers/deeplatform`：生产插件，完整实现 DeepPlatform 集成。
- `tests/providers/fake_provider.py`：刻意做小的参考实现，业务逻辑只用标准库，进程控制和
  文件发布复用核心提供的通用基础设施，不加载任何训练框架；它用真实子进程写出一次训练应有的
  文件，用来证明边界可替换。

## 1. 选择 provider

`BATTERYLAND_PROVIDER` 支持两种写法：

```bash
# 内置插件：加载 batteryland.providers.<name>.gateway:create_provider
BATTERYLAND_PROVIDER=deeplatform

# 任意可导入模块中的工厂函数：module:factory
BATTERYLAND_PROVIDER=tests.providers.fake_provider:create_provider
```

裸名称只允许小写字母、数字和下划线，默认值是 `deeplatform`。`module:factory` 的模块路径
必须是绝对导入路径，`factory` 必须是可调用对象。名称写错、模块不存在、工厂缺失或不可调用时，
容器在启动阶段抛出 `ProviderSelectionError`，错误信息会点名 `BATTERYLAND_PROVIDER`，不会带着
一个半初始化的 provider 继续运行。

工厂函数的签名固定为：

```python
def create_provider(
    settings, *, experiment_root=None, storage_root=None
): ...
```

`settings` 是已经合并环境变量的 `Settings`；`experiment_root` 和 `storage_root` 是应用
实际使用的受管目录，插件不应自己另算一套。

## 2. 必须实现的契约

完整方法列表在 `src/batteryland/providers/interface.py` 的 `TrainingProvider`。按职责分为：

1. **身份与生命周期**：`runtime`、`revision()`、`identity()`、`facts()`、`environment()`、
   `start()`、`prune_runtime(keep)`、`close()`。`revision()` 用于校验回执和 checkpoint 绑定；`identity()` 应在
   启动实验前验证插件内容没有变化。`runtime` 是组件源码和 provider 运行时的根目录，
   `environment()` 返回每个 provider 子进程都要继承的环境变量。容器传入仍被引用的修订号集合
   `keep`；不管理运行时版本时，`prune_runtime` 返回空列表。启动中途失败也会调用 `close()`。
2. **组件目录**：`components(scope=None)`、`schema(scope, name)`、`tasks()`、
   `config_schema()`、`upload()`、`update()`、`delete_uploaded()`。组件记录至少需要
   `scope`、`type`、`path`、`source_hash`、`provider_commit`、`origin` 和 `schema`；
   `path` 相对于 `runtime`，因此组件源码页能直接读取它。
3. **校验**：`validate_structure()` 返回 `{"valid": bool, "components": [...]}`；核心只用
   其中的 `valid` 和每个组件的 `(scope, type, source_hash)` 生成验证回执。
   `normalize_config()` 在保存前改写过时的字段名；`structure_config()` 为结构校验准备配置
   （例如注入 checkpoint 占位路径）。组件改名后用 `normalize_claimed_versions()` 兼容旧回执。
4. **任务语义**：`task_descriptor(task_type)` 和 `task_for(config)` 返回
   `TaskDescriptor(kind, requires_checkpoint, evaluation_only)`。DeepPlatform 使用 `train`、
   `finetune`、`evaluate` 和 `federated`；联邦任务可选初始权重。核心根据声明检查绑定和签名。
5. **数据与划分策略**：`evaluate(config, split)` 返回 `Decision(supported, limitations)`。
   限制码会原样进入 `POST /api/v1/training/validation` 的 `limitations`；训练划分必须非空时
   返回 `empty_training_partition`。`managed_split_factories()` 声明哪些数据工厂的
   `split_file` 由平台在执行时注入；`bind_managed_split()` 返回注入后的配置副本。
6. **checkpoint**：`inspect_checkpoint()` 描述权重文件；`check_checkpoint()` 比较配置中的模型
   与权重并返回 `{"matches": bool, "differences": [...]}`；`write_pretrain()` 把非
   `model.safetensors` 的权重转换为运行时可用的预训练文件。回执中的 checkpoint 引用由核心
   生成，provider 不保存 bundle 元数据。
7. **执行**：`prepare(materialized)`、`spawn(prepared)`、`observe(receipt)`、
   `signal(receipt, stage)`。`prepare` 必须把运行目录放在 `experiment_root` 之下，并把
   `provider_config_sha256` 指向运行目录里的 `config.yaml`；`spawn` 返回
   `ProcessSupervisor.start()` 的进程回执，再补上 `intent_id`、`input_manifest_sha256`、
   `directory_ref`、`requested_device`、`provider_commit` 和 `runtime`。`stage` 只会是
   `interrupt`、`terminate` 或 `kill`。
8. **数据格式能力**：`data_formats()` 返回 `ProviderDataFormats`：
   `split_manifests()` 提供内置划分（没有就返回 `None`），`read_split(bytes)` 解析上传的
   划分文档，`provider_labels()` / `dataset_labels(root)` 返回标签读取器。没有标签时两个
   读取方法都返回 `None` 即可。划分文档的规范形状是
   `{"dataset": str, "train": [str], "val": [str], "test": [str]}`。
9. **模型特征能力**：`model_features()` 返回 `ModelFeatures`，域迁移分析需要
   `source(root)` 找到模型源码，`architectures(source)` 列出架构，
   `specification(...)` 校验参数，`run(request, progress)` 执行 embedding worker。
   如果 provider 不提供这项能力，方法应抛出
   `DomainError("unsupported_capability", "...")` 并说明缺少什么；域迁移页面会把它转换成
   明确的能力错误，而不是崩溃。
10. **导出**：`export_script()` 返回模型导出 worker 的路径。不提供导出时也应返回一个会写出
    明确错误信息的脚本，让导出接口失败得可读。
11. **联邦训练**：`federated_support()` 返回 `FederatedSupport`，声明运行器标识、任务类型、
    任务参数及各策略的 JSON Schema；不提供联邦训练时返回 `None`。这里不能加载训练框架。

所有错误都使用 `batteryland.common.errors.DomainError(symbol, message)`。核心负责把
`symbol` 映射成 HTTP 状态码。

## 3. 核心对一次运行的文件要求

`prepare` 创建运行目录，`spawn` 启动真实子进程。核心不会调用训练框架，只会扫描运行目录：

- `metrics.jsonl`：每行一条 epoch 指标，至少包含 `epoch`；阶段放在 `train`、`validation`、
  `test` 对象里。结果服务会增量收集。
- `best_result.json`：最终结果，至少包含 `epoch` 和 `test`；如果配置声明了
  `test_predictions`，每个条目需要 `file_name`、`prediction` 和 `target`。
- `console.log`：子进程标准输出/标准错误；由 `ProcessSupervisor.start()` 自动创建并重定向。
- `checkpoint/`：普通训练保存 `model.safetensors`（或 `model.pth`/`model.pt`）以及
  `label_scaler`、`life_class_scaler`。成功实验结束时，核心会注册权重包。
  联邦房间模式只归档 `checkpoint/last/model.safetensors`，没有共享 scaler，不能直接导出 ONNX。
- 运行目录本身必须在 `experiment_root` 下。`prepare` 还要写入 `config.yaml`，因为恢复执行
  回执时会校验它的 SHA-256。

`tests/providers/fake_worker.py` 是最小的文件样例：它不加载任何框架，写出的内容足以让
结果、日志、产物和 checkpoint 注册全部通过。

## 4. 边界测试

每个 provider 至少应通过以下检查：

- `tests/architecture/test_provider_boundary.py`：核心不得静态导入具体插件；插件不得导入应用
  服务或数据库；契约包保持框架无关；`batteryland` 源码中不出现 `__init__.py`。
  共享的 `Record` 取自 `batteryland.common.types`；训练解释器探测用
  `batteryland.common.training_runtime.TrainingRuntime`。`tests/unit/test_startup_imports.py`
  会在禁用第三方依赖的解释器中导入 `TrainingProvider`。
- `tests/contract/test_provider_interface.py`：DeepPlatform 实现覆盖 `TrainingProvider`
  的每个成员且参数一致。新插件应增加同等的契约测试；参考 fake 对应
  `tests/contract/test_fake_provider_contract.py`。
- `tests/integration/test_fake_provider.py`：通过公开 HTTP 路由验证选择、组件、任务、
  配置 Schema、校验、保存、提交、真实子进程执行、结果收集和 checkpoint 注册。
- DeepPlatform 插件还要运行 manifest 校验：
  `python -m batteryland.providers.deeplatform.provider_manifest --check --provider-root src/deeplatform`。

测试用 provider 可以直接放在 `tests/providers/`，用 `module:factory` 选择，不必伪装成
`batteryland.providers` 下的包。生产插件建议仍放在
`src/batteryland/providers/<name>/`，并用裸名称选择，以保持默认部署路径稳定。

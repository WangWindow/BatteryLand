# 模型导出

已完成实验可在实验详情页通过“导出模型”下载部署包。导出使用独立训练环境中的
PyTorch 构建模型，并转换为自包含的 ONNX 图；生产推理只需要 ONNX Runtime。

## 环境

```bash
UV_PROJECT_ENVIRONMENT=.venv-training uv sync --python 3.14 \
  --only-group training --only-group deploy
```

`deploy` 组包含 `onnx`、`onnxruntime`、`onnxscript` 和 `ml-dtypes`。训练环境路径由
`BATTERYLAND_TRAINING_PYTHON` 指定，默认是 `.venv-training/bin/python`。

## 流程

```text
已完成实验
  → 读取 validated input 中的训练配置
  → 从执行回执定位运行目录和平台注入的 workspace/split/cache 路径
  → 找到 checkpoint/model.safetensors、label_scaler 与可选 life_class_scaler
  → 在训练环境按运行配置重建 data factory 和模型并加载权重
  → 取真实批次，按 forward 必填位置参数映射为输入
  → 用 dynamo 导出，失败回退 legacy；保留动态 batch 轴
  → 在 ONNX Runtime 上用两个不同 batch 大小校验
  → 可选 FP16 / INT8
  → 打包推理脚本、元数据、示例输入和源文件
```

导出包结构：

```text
batteryland-export-<experiment>/
  model.onnx              自包含推理模型
  infer.py                读取 metadata.json 的通用 ONNX Runtime 推理脚本
  example_input.npz       真实批次示例输入（以 forward 参数名命名）
  expected_output.npz     示例参考输出
  metadata.json           模型、输入输出、scaler 参数/属性、导出器、opset、校验误差、校验和
  requirements.txt        运行时依赖
  README.md               由 metadata 生成的输入输出和校验说明
  source/config.yaml      运行配置（含平台注入路径）
  source/experiment.yaml   原始实验文档；仅当实验由带 batteryland 信封的 YAML 文档创建时出现，
                           此时 source/config.yaml 是实际运行的 provider 配置
  source/<weights>        原始权重
  source/label_scaler     原始标签 scaler
  source/life_class_scaler 可选的生命周期分类 scaler
```

导出服务的实现位于第一方捆绑包 `src/batteryland/bundles/first_party/onnx_export/`；
`experiments/artifacts/export/service.py` 是一个版本的兼容入口，公开路由
`GET /api/v1/experiments/{id}/export` 不变。

## 输入输出

输入名称、形状与 dtype 来自导出实际消费的张量，写入 `metadata.json`。对现有 BatteryLife 模型
通常是 `cycle_curve_data: float32 [batch, N, 3, L]` 或 `[batch, N, 2, 6, 128]`，以及
`curve_attn_mask: float32 [batch, N]`。输出 `prediction` 为 `float32 [batch, 1]`。

当标签 scaler 是普通单特征 `StandardScaler` 时，输出已经折算为总寿命 cycles；带额外属性的
scaler（例如 XQ 的 log-EOL 与曲线统计）保持原始模型输出，反标准化由使用方根据
`metadata.json` 的 `eol_scaler.parameters/attributes` 完成。输入需要由调用方按训练流程完成
归一化、重采样和充放电顺序处理；导出包不读取原始 PKL 文件，也不包含数据预处理。

## 限制

- `forward` 的数据输入必须是按 batch 第一维排列的位置张量，输出为每样本一个值。
- 导出的模型必须能由 provider 的 `model` 注册表构建，并能严格加载 checkpoint 权重。
- 自定义 CUDA 算子或导出不兼容的模型会返回明确错误（含算子名），不会生成不完整包。
- 运行目录不可用时退回配置中的显式曲线尺寸；两者都没有时导出失败并指出缺失项。
- INT8 为动态量化，存在量化误差；FP16 保持输入输出为 FP32。

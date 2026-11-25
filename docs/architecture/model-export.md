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
  → 找到 checkpoint/model.safetensors 与 label_scaler
  → 在训练环境构建 DeepPlatform 模型并加载权重
  → 用 example input 校验 PyTorch 输出
  → 导出 ONNX，可选 FP16 / INT8
  → 打包推理脚本、元数据、示例输入和源文件
```

导出包结构：

```text
batteryland-export-<experiment>/
  model.onnx              自包含推理模型
  infer.py                ONNX Runtime 推理脚本
  example_input.npz       示例输入
  expected_output.npz     示例参考输出
  metadata.json           模型、输入输出、scaler、校验和
  requirements.txt        运行时依赖
  source/config.yaml      原始训练配置
  source/<weights>        原始权重
  source/label_scaler     原始 EOL 标准化器
```

## 输入输出

- `cycle_curve_data`：`float32 [B,N,3,L]`，通道 V/I/Q。
- `curve_attn_mask`：`float32 [B,N]`，从第一个周期开始连续可见为 1。
- `eol_cycles`：`float32 [B,1]`，总寿命 cycles，标签反标准化已写入计算图。

输入需要由调用方按训练流程完成归一化、重采样和充放电顺序处理；导出包不读取原始
PKL 文件，也不包含数据预处理。

## 限制

- 仅支持单输出 EOL / classification 模型，接口为曲线与 mask 输入、每样本一个输出。
- 模型必须能由 provider 的 `model` 注册表构建，并能严格加载 checkpoint 权重。
- 自定义 CUDA 算子或导出不兼容的模型会返回明确错误，不会生成不完整包。
- INT8 为动态量化，存在量化误差；FP16 保持输入输出为 FP32。

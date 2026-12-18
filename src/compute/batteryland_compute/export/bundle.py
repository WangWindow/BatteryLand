"""Build the CPU kit in a fresh inference process without importing PyTorch."""

import hashlib
import io
import json
import math
import zipfile
from pathlib import Path

import numpy as np
import onnxruntime as ort

from batteryland_compute.export.inference import benchmark


def package() -> None:
    file = Path("manifest.json")
    info = json.loads(file.read_text(encoding="utf-8"))
    model = Path("model.onnx").read_bytes()
    if hashlib.sha256(model).hexdigest() != info["modelSha256"]:
        raise ValueError("Unexpected model digest")
    sample = np.load("tmp/example.npy", allow_pickle=False)
    reference, performance = benchmark(model, sample)
    if not math.isclose(
        reference, info["reference"], rel_tol=1e-5, abs_tol=1e-3
    ):
        raise ValueError("Packaged model changed the reference estimate")
    info["benchmark"] = performance
    file.write_text(
        json.dumps(info, indent=2, allow_nan=False), encoding="utf-8"
    )
    _archive(info, sample)


def _archive(manifest: dict, example: np.ndarray) -> None:
    source = Path(__file__).resolve().parents[1]
    sample = io.BytesIO()
    np.save(sample, example, allow_pickle=False)
    with zipfile.ZipFile("cpu.zip", "w", zipfile.ZIP_DEFLATED) as bundle:
        for name in ("manifest.json", "model.onnx"):
            bundle.write(name)
        bundle.write(source / "export/inference.py", "infer.py")
        for name in (
            "__init__.py",
            "data/__init__.py",
            "data/features.py",
            "data/signals.py",
        ):
            bundle.write(source / name, "batteryland_compute/" + name)
        bundle.writestr("example.npy", sample.getvalue())
        bundle.writestr(
            "requirements.txt",
            f"numpy=={np.__version__}\nonnxruntime=={ort.__version__}\n",
        )
        bundle.writestr(
            "README.md",
            f"""# BatteryLand · {manifest["model"]} CPU 推理

运行来源 R{manifest["runNumber"]}，采用第 {manifest["epoch"]} 轮的权重。
目标为寿命终点 EOL，单位为圈。模型内部已完成标签反标准化。

## 首次使用

在装有 Python 3.14 的 Linux x86-64 主机上解压，保留全部文件。
仅加载自己信任的模型。可以用以下命令安装推理依赖并计算示例。

```bash
python -m pip install -r requirements.txt
python infer.py
```

默认输入 `example.npy` 来自合成信号，仅用于数值核对。
导出图的参考值为 {manifest["reference"]:.6f} 圈。脚本会核对权重摘要和参考值。

导出精度为 {manifest["precision"].upper()}。FP32 保留浮点权重。
INT8 使用 ONNX Runtime 对常量权重矩阵乘法做动态量化，部分运算仍为浮点。
相对训练模型的三组合成输入最大绝对偏差为 {manifest["maxAbsoluteError"]:.6f} 圈。
精度与性能会随硬件和数据变化，请在目标设备复核。

使用 `python infer.py --benchmark` 记录单样本 CPU 测量值。
`benchmark` 给出会话创建耗时、预热后的推理耗时中位数与 P95（毫秒）。
Linux 峰值常驻内存以字节表示，包含整个推理进程。
测量不包括读取输入和信号预处理，可用自己的输入文件重复测量。

## 使用自己的电芯

`python infer.py cell.json` 读取一个 BatteryLife JSON 对象。
需要正的 `nominal_capacity_in_Ah` 和按采集顺序排列的 `cycle_data`。
每条循环包含等长的 `voltage_in_V`、`current_in_A`、
`charge_capacity_in_Ah` 和 `discharge_capacity_in_Ah` 数组。
按采集顺序选取前 {example.shape[1]} 条记录，请自行确保窗口早于 EOL。

也可以用 `python infer.py input.npy` 读取预处理的 float32 数组。
形状为 `{list(example.shape)}`，依次为批次、循环记录、三个通道、采样点。
电流达到正负 0.01 C 的点分别进入充电和放电段，去掉无效测量与负容量。
按采集顺序线性插值，两段各占一半点数，先充后放。
各通道为按本圈峰值归一化的电压、电流倍率和相对额定容量。
详细算法见 `batteryland_compute/data/features.py`。

可复用 `infer.session` 与 `infer.predict` 完成多次推理。
示例核对只验证转换精度，实际预测误差请结合目标工况另行评估。
""",
        )

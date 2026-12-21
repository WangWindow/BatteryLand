"""在所选训练环境中校验导入文件。工作目录仅包含服务端按固定角色保存的文件。"""

import hashlib
import json
import os
import shutil
import stat
import sys
import zipfile
from contextlib import redirect_stdout
from pathlib import Path

MIB = 1024**2
WEIGHTS = "checkpoint/model.safetensors"
SCALERS = "checkpoint/scalers.json"
GRAPH = "model.onnx"
MANIFEST = "manifest.json"


def _object(text, name):
    try:
        value = json.loads(text)
    except (ValueError, UnicodeError) as exc:
        raise ValueError(f"{name} 不是有效的 JSON") from exc
    if not isinstance(value, dict):
        raise ValueError(f"{name} 应为 JSON 对象")
    return value


def _extract(archive, name, checksums=None, *, save=False):
    """只读固定成员，限制实际解压长度，不沿用归档路径、权限或符号链接。"""
    limit = (
        2048
        if name in (GRAPH, WEIGHTS)
        else 16
        if name in ("run.json", "best_result.json", "metrics.jsonl")
        else 1
    ) * MIB
    if name not in archive.namelist():
        raise ValueError(f"归档中缺少 {name}")
    entry = archive.getinfo(name)
    if not 0 < entry.file_size <= limit or stat.S_ISLNK(
        entry.external_attr >> 16
    ):
        raise ValueError(f"{name} 文件无效或超过大小限制")
    if save and entry.file_size > shutil.disk_usage(".").free - 256 * MIB:
        raise ValueError("剩余空间不足以解压模型")
    digest = hashlib.sha256()
    with archive.open(entry) as stream:
        if save:
            path = Path(name)
            path.parent.mkdir(exist_ok=True)
            with path.open("xb") as output:
                while chunk := stream.read(MIB):
                    limit -= len(chunk)
                    if limit < 0:
                        raise ValueError(f"{name} 超过大小限制")
                    output.write(chunk)
                    digest.update(chunk)
            data = None
        else:
            data = stream.read(limit + 1)
            if len(data) > limit:
                raise ValueError(f"{name} 超过大小限制")
            digest.update(data)
    if checksums is not None and checksums.get(name) != digest.hexdigest():
        raise ValueError(f"归档中 {name} 的 SHA256 校验失败")
    return data


def unpack():
    with zipfile.ZipFile("archive.zip") as archive:
        names = archive.namelist()
        if len(names) != len(set(names)):
            raise ValueError("归档中存在同名文件")
        if "run.json" not in names:
            if GRAPH not in names or MANIFEST not in names:
                raise ValueError("请选择 BatteryLand 实验归档或 ONNX 推理包")
            for name in (GRAPH, MANIFEST):
                _extract(archive, name, save=True)
            return {"kind": "graph"}
        checksums = {}
        for line in (
            _extract(archive, "SHA256SUMS").decode("utf-8").splitlines()
        ):
            digest, _, name = line.partition("  ")
            if not name or name in checksums:
                raise ValueError("归档校验清单无效")
            checksums[name] = digest
        run = _object(_extract(archive, "run.json", checksums), "run.json")
        if run.get("format") != "batteryland.run.v1":
            raise ValueError("无法识别的实验归档格式")
        for name in ("config.yaml", SCALERS, WEIGHTS):
            _extract(archive, name, checksums, save=True)
        epoch = None
        if "best_result.json" in names:
            best = _object(
                _extract(archive, "best_result.json", checksums),
                "best_result.json",
            )
            epoch = best.get("epoch")
            if type(epoch) is not int or epoch < 0:
                epoch = None
            if epoch is not None and best.get("stage"):
                lines = _extract(
                    archive, "metrics.jsonl", checksums
                ).splitlines()
                for offset, line in enumerate(lines):
                    if (
                        _object(line, "metrics.jsonl").get("stage")
                        == best["stage"]
                    ):
                        epoch += offset
                        break
                else:
                    raise ValueError("最佳权重与训练阶段记录不匹配")
        return {"kind": "weights", "name": run.get("name"), "epoch": epoch}


def _restore_scaler(values, name):
    import numpy as np
    from components.datafactory.curves import XQ_GRID, export_layout
    from sklearn.preprocessing import StandardScaler

    scaler = StandardScaler()
    if not isinstance(values, dict):
        raise ValueError(f"scalers.json 缺少 {name}")
    for key in ("mean", "scale", "var"):
        data = values.get(key)
        if (
            not isinstance(data, list)
            or len(data) != 1
            or type(data[0]) not in (float, int)
        ):
            raise ValueError(f"{name}.{key} 需要单个数值的数组")
        array = np.asarray(data, dtype=np.float64)
        if (
            not np.isfinite(array).all()
            or (key == "scale" and array[0] <= 0)
            or (key == "var" and array[0] < 0)
        ):
            raise ValueError(f"{name}.{key} 无效")
        setattr(scaler, key + "_", array)
    scaler.n_features_in_ = 1
    if "log_eol" in values:
        if type(values["log_eol"]) is not bool:
            raise ValueError(f"{name}.log_eol 应为布尔值")
        scaler.xq_log_eol_ = values["log_eol"]
    if values.get("curve_stats") is not None:
        export_layout("xq", 1, 2 * len(XQ_GRID), values)
        scaler.xq_curve_stats_ = np.asarray(
            values["curve_stats"], dtype=np.float64
        )
        scaler.xq_curve_format_ = values["curve_format"]
    return scaler


def _model_state(label):
    """仅构造已登记网络的张量描述，不打开数据集或启动训练任务。"""
    import torch
    import yaml
    from core.builder.builder import resolve_params
    from core.config.schema import ConfigLoader, parse_config
    from core.register.autodiscover import autodiscover_components
    from core.register.registryhub import R

    with Path("config.yaml").open(encoding="utf-8") as stream:
        spec = parse_config(yaml.load(stream, Loader=ConfigLoader))
    components = {item.name: item for item in spec.components}
    model = components["model"]
    factory = components["datafactory"]
    inputs = {**spec.mate, "device": "cpu"}
    autodiscover_components(
        packages=("components.models", "components.datafactory")
    )
    registration = R.dataFactory.get(factory.type)
    if "log_eol" in factory.params:
        log_eol = resolve_params(factory.params["log_eol"], inputs)
        if getattr(label, "xq_log_eol_", False) != log_eol:
            raise ValueError("scalers.json 与数据工厂的 log_eol 设置不一致")
    inputs[factory.name] = {
        "channels": list(getattr(registration, "channels", ())),
        "early_cycle_threshold": resolve_params(
            factory.params.get("early_cycle_threshold"), inputs
        ),
    }
    params = resolve_params(model.params, inputs)
    with torch.device("meta"):
        return R.model.get(model.type)(**params).state_dict()


def check_weights():
    import torch
    from core.experiment.scalers import save_scalers
    from safetensors import safe_open

    scalers = _object(Path(SCALERS).read_bytes(), SCALERS)
    label = _restore_scaler(scalers.get("label"), "label")
    life = _restore_scaler(scalers.get("life_class"), "life_class")
    expected = _model_state(label)
    with safe_open(WEIGHTS, framework="pt", device="cpu") as weights:
        keys = set(weights.keys())
        if not keys or keys != set(expected):
            raise ValueError("权重参数名与模型配置不匹配，请核对模型类型和层数")
        for name, tensor in expected.items():
            if tuple(weights.get_slice(name).get_shape()) != tuple(
                tensor.shape
            ):
                raise ValueError(f"权重参数 {name} 的形状与模型配置不匹配")
            if tensor.is_floating_point():
                value = weights.get_tensor(name)
                if not value.is_floating_point() or any(
                    not torch.isfinite(chunk).all()
                    for chunk in value.flatten().split(MIB)
                ):
                    raise ValueError(f"权重参数 {name} 包含无效数值或类型不符")
    # Never deserialize joblib objects from the archive.
    save_scalers("checkpoint", label, life)
    return {"tensors": len(keys)}


def _port(value, onnx):
    if not value.type.HasField("tensor_type"):
        return {
            "name": value.name,
            "type": value.type.WhichOneof("value"),
            "shape": [],
        }
    tensor = value.type.tensor_type
    shape = [
        getattr(dim, dim.WhichOneof("value") or "", None)
        for dim in tensor.shape.dim
    ]
    dtype = onnx.TensorProto.DataType.Name(tensor.elem_type).lower()
    return {
        "name": value.name,
        "type": "float32" if dtype == "float" else dtype,
        "shape": shape,
    }


def _inputs(ports):
    if len(ports["inputs"]) != 1 or len(ports["outputs"]) != 1:
        raise ValueError("EOL 评估需要一个输入和一个输出")
    source, result = ports["inputs"][0], ports["outputs"][0]
    shape = source["shape"]
    if (
        source["type"] != "float32"
        or len(shape) not in (4, 5)
        or any(type(n) is not int or n < 1 for n in shape)
    ):
        raise ValueError("EOL 评估需要固定形状的 float32 输入")
    if result["shape"] not in ([1], [1, 1]) or result["type"] not in (
        "float32",
        "double",
        "float16",
    ):
        raise ValueError("EOL 评估需要输出单个浮点数，形状为 [1] 或 [1, 1]")
    return {"input": source["name"], "output": result["name"], "shape": shape}


def _manifest(ports, viq):
    from components.datafactory.curves import export_layout

    fields = _inputs(ports)
    with Path(GRAPH).open("rb") as stream:
        fields["modelSha256"] = hashlib.file_digest(
            stream, "sha256"
        ).hexdigest()
    info = {} if viq else _object(Path(MANIFEST).read_bytes(), MANIFEST)
    if not viq:
        if (
            info.get("format")
            not in ("deeplatform.eol.onnx.v1", "batteryland.eol.onnx.v1")
            or info.get("target_task_type") != "eol"
        ):
            raise ValueError(
                "请选择 BatteryLand 或 DeepPlatform 导出的 EOL 清单"
            )
        for key, value in fields.items():
            if info.get(key) != value:
                raise ValueError(f"manifest.json 的 {key} 与 ONNX 文件不匹配")
    shape = fields["shape"]
    layout = "viq" if viq or len(shape) == 4 else "xq"
    stats = {
        "curve_format": info.get("preprocessing"),
        "curve_stats": info.get("curveStats"),
    }
    spec = export_layout(
        layout, shape[1], shape[-1] * (2 if layout == "xq" else 1), stats
    )
    if shape != spec["shape"]:
        raise ValueError("ONNX 输入形状与声明的电芯数据布局不符")
    for key in ("preprocessing", "channels"):
        if (key == "preprocessing" and not viq or key in info) and info.get(
            key
        ) != spec[key]:
            raise ValueError(f"清单中的 {key} 与当前预处理规则不一致")
    targets = info.get("targets", [info.get("edge_device_type", "cpu")])
    if (
        not isinstance(targets, list)
        or not targets
        or any(t not in ("cpu", "cuda") for t in targets)
    ):
        raise ValueError("manifest.json 的推理设备无效")
    result = {
        **fields,
        **spec,
        "format": "deeplatform.eol.onnx.v1",
        "target_task_type": "eol",
        "targets": list(dict.fromkeys(targets)),
        "versions": {},
    }
    if "precision" in info:
        if info["precision"] not in ("fp32", "fp16", "int8"):
            raise ValueError("清单中的模型精度无效")
        result["precision"] = info["precision"]
    if isinstance(info.get("model"), str):
        result["model"] = info["model"][:100]
    if info.get("jsonInput") is False:
        result["jsonInput"] = False
    return result


def _check_embedded(message, onnx):
    if isinstance(message, onnx.TensorProto) and (
        message.external_data
        or message.data_location == onnx.TensorProto.EXTERNAL
    ):
        raise ValueError("请先将外部权重合并到单个 ONNX 文件")
    for field, value in message.ListFields():
        if field.message_type:
            for child in value if field.is_repeated else [value]:
                _check_embedded(child, onnx)


def check_graph(viq):
    import onnx

    model = onnx.load(GRAPH, load_external_data=False)
    _check_embedded(model, onnx)
    onnx.checker.check_model(model)
    graph = model.graph
    params = {v.name for v in graph.initializer} | {
        v.values.name for v in graph.sparse_initializer
    }
    ports = {
        "inputs": [_port(v, onnx) for v in graph.input if v.name not in params],
        "outputs": [_port(v, onnx) for v in graph.output],
        "opset": next(
            (v.version for v in model.opset_import if not v.domain), None
        ),
    }
    if viq or Path(MANIFEST).exists():
        info = _manifest(ports, viq)
        # Never resolve a foreign run ID against the local database.
        Path(MANIFEST).write_text(
            json.dumps(info, allow_nan=False, indent=2), encoding="utf-8"
        )
    else:
        try:
            _inputs(ports)
            ports["reason"] = (
                "缺少预处理和 EOL 输出说明，可随 manifest.json 重新导入。"
            )
        except ValueError as exc:
            ports["reason"] = str(exc)
    return {"inspection": ports}


def main():
    sys.path.insert(0, os.environ["BATTERYLAND_PLATFORM"])
    action = sys.argv[1]
    if action == "archive":
        return unpack()
    if action == "weights":
        return check_weights()
    if action in ("graph", "viq"):
        return check_graph(action == "viq")
    raise ValueError("未知导入类型")


if __name__ == "__main__":
    try:
        with redirect_stdout(sys.stderr):
            response = main()
        print(json.dumps(response, allow_nan=False))
    except ImportError as exc:
        print(json.dumps({"error": f"请在环境中补全训练依赖。{exc}"}))
    except Exception as exc:
        print(json.dumps({"error": str(exc)[:360] or type(exc).__name__}))

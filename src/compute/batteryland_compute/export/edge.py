"""Produce a single-file ONNX graph and a self-contained CPU deployment kit."""

import hashlib
import json
import math
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch
from torch import nn

from batteryland_compute.export.inference import predict, session
from batteryland_compute.models.cycle import build_model
from batteryland_compute.training.eol import load_weights


class EolModel(nn.Module):
    """Expose the original EOL unit directly, without separate scaler files."""

    def __init__(self, config: dict):
        super().__init__()
        self.network = build_model(config)
        self.scale = load_weights("weights.npz", self.network)

    def forward(self, signals: torch.Tensor) -> torch.Tensor:
        scaled = self.network(signals)
        return scaled * self.scale.scale + self.scale.mean


def _example(shape: tuple[int, ...]) -> torch.Tensor:
    """Synthesize a deterministic input without exporting a research record."""
    _, cycles, _, points = shape
    t = torch.linspace(0, 1, points // 2, device="cuda:0")
    voltage = torch.cat((0.8 + t * 0.2, 1.0 - t * 0.2))
    current = torch.cat((1 - t * 0.7, -torch.ones_like(t)))
    capacity = torch.cat((t, t))
    signals = torch.stack((voltage, current, capacity)).repeat(1, cycles, 1, 1)
    signals[0, :, 2] *= torch.linspace(1, 0.95, cycles, device=t.device)[
        :, None
    ]
    return signals


def _strip_debug_info(message) -> None:
    """Drop exporter traces, including absolute paths, throughout the graph."""
    for field, value in message.ListFields():
        if field.name in {"doc_string", "metadata_props"}:
            message.ClearField(field.name)
        elif field.message_type:
            if field.is_repeated:
                for child in value:
                    _strip_debug_info(child)
            else:
                _strip_debug_info(value)


def _quantize(graph: onnx.ModelProto) -> tuple[bytes, int]:
    from onnxruntime.quantization import QuantType, quantize_dynamic
    from onnxruntime.quantization.shape_inference import quant_pre_process

    # Inputs have fixed dimensions. Use standard ONNX shape inference
    # without fusing operators into execution-provider-specific domains.
    prepared = Path("tmp/prepared.onnx")
    quant_pre_process(
        graph, prepared, skip_optimization=True, skip_symbolic_shape=True
    )
    quantize_dynamic(
        prepared,
        "model.onnx",
        op_types_to_quantize=["MatMul"],
        per_channel=True,
        weight_type=QuantType.QInt8,
        extra_options={"MatMulConstBOnly": True},
    )
    quantized = onnx.load("model.onnx", load_external_data=False)
    _strip_debug_info(quantized)
    count = sum(
        node.op_type == "MatMulInteger" for node in quantized.graph.node
    )
    if not count:
        raise ValueError("No compatible weights for dynamic quantization")
    data = quantized.SerializeToString()
    onnx.checker.check_model(data)
    return data, count


def export() -> None:
    spec = json.loads(Path("request.json").read_text(encoding="utf-8"))
    config = spec["config"]
    shape = (1, config["early_cycles"], 3, config["points_per_cycle"])
    example = _example(shape)
    torch.set_num_threads(2)
    torch.backends.mha.set_fastpath_enabled(False)
    model = EolModel(config).eval().to("cuda:0")
    torch.onnx.export(
        model,
        (example,),
        "model.onnx",
        input_names=["signals"],
        output_names=["eol_cycles"],
        dynamo=True,
        external_data=False,
        verbose=False,
    )
    graph = onnx.load("model.onnx", load_external_data=False)
    _strip_debug_info(graph)
    data = graph.SerializeToString()
    onnx.checker.check_model(data)
    float_size = len(data)
    runtime = session(data)
    samples = (example, example * 0.9, torch.zeros_like(example))
    with torch.no_grad():
        originals = [model(sample).item() for sample in samples]
    float_errors = []
    for sample, original in zip(samples, originals, strict=True):
        converted = predict(runtime, sample.cpu().numpy())
        float_errors.append(abs(original - converted))
        if not math.isclose(original, converted, rel_tol=1e-5, abs_tol=1e-3):
            raise ValueError("Model conversion changed EOL estimates")
    precision = spec["precision"]
    operators = 0
    if precision == "int8":
        data, operators = _quantize(graph)
        runtime = session(data)
    elif precision != "fp32":
        raise ValueError("Unsupported precision")
    Path("model.onnx").write_bytes(data)
    estimates = [predict(runtime, sample.cpu().numpy()) for sample in samples]
    deviations = [abs(a - b) for a, b in zip(originals, estimates, strict=True)]
    manifest = {
        "format": "batteryland.eol.onnx.v1",
        "edge_device_type": "cpu",
        "target_task_type": "eol",
        "model": config["model"],
        "runId": spec["runId"],
        "runNumber": spec["runNumber"],
        "checkpoint": spec["checkpoint"],
        "epoch": spec["epoch"],
        "weightsSha256": spec["digest"],
        "modelSha256": hashlib.sha256(data).hexdigest(),
        "shape": list(shape),
        "preprocessing": spec["preprocessing"],
        "input": "signals",
        "output": "eol_cycles",
        "precision": precision,
        "floatBytes": float_size,
        "quantizedOperators": operators,
        "floatMaxAbsoluteError": max(float_errors),
        "sourceReference": originals[0],
        "reference": estimates[0],
        "maxAbsoluteError": max(deviations),
        "versions": {
            "torch": torch.__version__,
            "onnx": onnx.__version__,
            "onnxruntime": ort.__version__,
            "numpy": np.__version__,
        },
    }
    Path("manifest.json").write_text(
        json.dumps(manifest, indent=2, allow_nan=False), encoding="utf-8"
    )
    np.save("tmp/example.npy", example.cpu().numpy(), allow_pickle=False)

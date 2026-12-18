"""Inspect trusted single-file models and predict preprocessed EOL inputs."""

import hashlib
import json
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from onnx import AttributeProto, TensorProto

from batteryland_compute.export.inference import predict, session


class InvalidModel(ValueError):
    """Report only reason codes and bounded tensor metadata."""


def _signature(tensor: onnx.TypeProto.Tensor) -> str:
    """Omit identifiers and symbolic dimension names supplied by the graph."""
    try:
        dtype = TensorProto.DataType.Name(tensor.elem_type).lower()
    except ValueError:
        dtype = "unknown"
    dtype = {"float": "float32", "double": "float64"}.get(dtype, dtype)
    if not tensor.HasField("shape"):
        return f"{dtype} [?]"
    dims = tensor.shape.dim
    values = [
        str(dim.dim_value) if dim.HasField("dim_value") else "?"
        for dim in dims[:8]
    ]
    if len(dims) > 8:
        values.append("...")
    return f"{dtype} [{', '.join(values)}]"


def _tensor(tensor: TensorProto) -> None:
    if tensor.external_data or tensor.data_location == TensorProto.EXTERNAL:
        raise InvalidModel("external")


def _interface(model: onnx.ModelProto) -> tuple[int, ...]:
    graph = model.graph
    if len(graph.input) != 1 or len(graph.output) != 1:
        raise InvalidModel(f"arity {len(graph.input)} {len(graph.output)}")
    if (
        model.functions
        or model.training_info
        or graph.sparse_initializer
        or len(graph.node) > 4096
        or any(op.domain for op in model.opset_import)
    ):
        raise InvalidModel("graph")
    for initializer in graph.initializer:
        _tensor(initializer)
    for node in graph.node:
        if node.domain or node.op_type in ("Loop", "Scan", "If"):
            raise InvalidModel("graph")
        for attr in node.attribute:
            if attr.type in {
                AttributeProto.GRAPH,
                AttributeProto.GRAPHS,
                AttributeProto.SPARSE_TENSOR,
                AttributeProto.SPARSE_TENSORS,
            }:
                raise InvalidModel("graph")
            if attr.HasField("t"):
                _tensor(attr.t)
            for tensor in attr.tensors:
                _tensor(tensor)
    x = graph.input[0].type.tensor_type
    y = graph.output[0].type.tensor_type
    shape = tuple(dim.dim_value for dim in x.shape.dim)
    if (
        x.elem_type != TensorProto.FLOAT
        or len(shape) != 4
        or shape[0] != 1
        or not 1 <= shape[1] <= 200
        or shape[2] != 3
        or not 16 <= shape[3] <= 512
        or shape[3] % 2
    ):
        raise InvalidModel(f"inputs {_signature(x)}")
    if y.elem_type != TensorProto.FLOAT or tuple(
        dim.dim_value for dim in y.shape.dim
    ) not in {(1,), (1, 1)}:
        raise InvalidModel(f"output {_signature(y)}")
    return shape


def validate() -> None:
    data = Path("model.onnx").read_bytes()
    # Never resolve sidecar weights from a model-supplied path.
    model = onnx.load_model_from_string(data)
    shape = _interface(model)
    onnx.checker.check_model(data)
    runtime = session(data)
    value = predict(runtime, np.ones(shape, dtype="<f4"))
    manifest = {
        "format": "batteryland.eol.onnx.v1",
        "edge_device_type": "cpu",
        "target_task_type": "eol",
        "modelSha256": hashlib.sha256(data).hexdigest(),
        "shape": shape,
        "preprocessing": "batteryland.viq.v1",
        "input": runtime.get_inputs()[0].name,
        "output": runtime.get_outputs()[0].name,
        "reference": value,
        "versions": {
            "onnx": onnx.__version__,
            "onnxruntime": ort.__version__,
            "numpy": np.__version__,
        },
    }
    Path("manifest.json").write_text(
        json.dumps(manifest, indent=2, allow_nan=False), encoding="utf-8"
    )


def evaluate() -> None:
    context = json.loads(Path("context.json").read_text(encoding="utf-8"))
    config = context["config"]
    cells = context["cells"]
    values = np.memmap(
        "inputs.f32",
        dtype="<f4",
        mode="r",
        shape=(
            len(cells),
            config["early_cycles"],
            3,
            config["points_per_cycle"],
        ),
    )
    runtime = session(Path("weights.onnx").read_bytes())
    outputs = []
    for i, cell in enumerate(cells):
        estimate = predict(runtime, values[i : i + 1])
        outputs.append(
            {
                "id": cell["id"],
                "estimate": estimate,
                "lower": None,
                "upper": None,
            }
        )
    Path("predictions.json").write_text(
        json.dumps(outputs, allow_nan=False), encoding="utf-8"
    )

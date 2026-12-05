"""Standalone ONNX export worker, executed in the training environment.

The worker first tries to reproduce the experiment's own input pipeline from the
saved run configuration: build the registered data factory and model, take one
real batch and use the tensors the model's ``forward`` consumes.  Only when that
pipeline cannot yield a batch does it fall back to the historical explicit-shape
sample.  The decision and the chosen exporter are recorded in ``metadata.json``.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import random
import sys
import traceback
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import onnx  # ty: ignore[unresolved-import]
import onnxruntime as ort  # ty: ignore[unresolved-import]
import torch  # ty: ignore[unresolved-import]
from safetensors.torch import load_file  # ty: ignore[unresolved-import]

OUTPUT_NAME = "prediction"
MINIMUM_OPSET = 18


def _load_bundle_module() -> Any:
    """Load the pure helper module without importing the backend package."""
    path = Path(__file__).with_name("bundle.py")
    spec = importlib.util.spec_from_file_location("_batteryland_export_bundle", path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Export helper module is unavailable: {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        sys.modules.pop(spec.name, None)
        raise
    return module


BUNDLE = _load_bundle_module()
ExportVerificationError = BUNDLE.ExportVerificationError


def sha256(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def load_state(path: Path) -> dict[str, torch.Tensor]:
    if path.suffix.casefold() == ".safetensors":
        state = load_file(str(path), device="cpu")
    else:
        value = torch.load(path, map_location="cpu", weights_only=True)
        state = value.get("state_dict", value) if isinstance(value, dict) else value
    if not isinstance(state, dict) or not all(
        isinstance(key, str) and isinstance(value, torch.Tensor) for key, value in state.items()
    ):
        raise ValueError("Checkpoint must contain a tensor state_dict")
    for prefix in ("module.", "_orig_mod."):
        if state and all(key.startswith(prefix) for key in state):
            state = {key[len(prefix) :]: value for key, value in state.items()}
    return state


def configure_imports(request: dict[str, Any]) -> Any:
    """Put the experiment runtime first and reproduce the run's environment."""
    provider_root = Path(request["provider_root"]).resolve()
    pipeline = request.get("pipeline")
    if isinstance(pipeline, dict):
        runtime_root = Path(pipeline["runtime_root"]).resolve()
        paths = [str(runtime_root), str(provider_root)]
        os.chdir(runtime_root)
        data_root = pipeline.get("data_root")
        if data_root:
            os.environ["BATTERYLAND_DATA_ROOT"] = str(data_root)
        roots = pipeline.get("allowed_source_roots") or []
        os.environ["BATTERYLAND_ALLOWED_SOURCE_ROOTS"] = json.dumps(roots)
        xq_raw_root = pipeline.get("xq_raw_root")
        if xq_raw_root:
            os.environ["BATTERYLAND_XQ_RAW_ROOT"] = str(xq_raw_root)
        else:
            os.environ.pop("BATTERYLAND_XQ_RAW_ROOT", None)
    else:
        paths = [str(provider_root)]
        os.chdir(provider_root)
        os.environ.pop("BATTERYLAND_DATA_ROOT", None)
        os.environ.pop("BATTERYLAND_ALLOWED_SOURCE_ROOTS", None)
        os.environ.pop("BATTERYLAND_XQ_RAW_ROOT", None)
    for path in paths:
        while path in sys.path:
            sys.path.remove(path)
    sys.path[:0] = paths
    from core.register.autodiscover import autodiscover_components

    autodiscover_components(("components",))
    from core.register.registryhub import R

    return R


def load_model_from_request(request: dict[str, Any], registry: Any) -> torch.nn.Module:
    factory = registry.model.get(request["model_type"])
    if not callable(factory):
        raise TypeError(f"Model {request['model_type']!r} is not callable")
    model = factory(**request["model_params"])
    if not isinstance(model, torch.nn.Module):
        raise TypeError(f"Model {request['model_type']!r} did not construct a torch module")
    model.load_state_dict(load_state(Path(request["weights_path"])), strict=True)
    return model.cpu().eval()


def build_from_experiment(
    config_path: Path, model_type: str, registry: Any, weights_path: Path
) -> tuple[torch.nn.Module, list[Any], dict[str, Any]]:
    """Instantiate only the model and its registered component dependencies."""
    import yaml
    from core.builder.builder import resolve_params
    from core.config.schema import order_components, parse_config, references

    config = yaml.safe_load(config_path.read_text(encoding="utf-8"))
    if not isinstance(config, dict):
        raise ValueError("Saved experiment config is not a mapping")
    parsed = parse_config(config)
    specs = {spec.name: spec for spec in parsed.components}
    matches = [
        spec
        for spec in parsed.components
        if spec.scope == "model" and spec.type == model_type.casefold()
    ]
    if len(matches) != 1:
        raise ValueError(
            f"Saved experiment config must define exactly one {model_type!r} model, "
            f"found {len(matches)}"
        )
    target = matches[0]
    context: dict[str, Any] = dict(parsed.mate)
    context["task"] = config.get("task")
    context["__experiment_path__"] = str(config_path.parent)
    needed: set[str] = set()

    def collect(spec: Any) -> None:
        if spec.name in needed:
            return
        needed.add(spec.name)
        for _, reference in references(spec.params, spec.path):
            child = specs.get(reference)
            if child is not None:
                collect(child)

    collect(target)
    # The model does not have to receive the data factory as a constructor
    # argument (CPMLP does not), but the example batch still comes from the
    # factory configured for this experiment.
    for spec in parsed.components:
        if spec.scope == "datafactory":
            collect(spec)
    ordered = order_components([specs[name] for name in sorted(needed)], set(context))
    for spec in ordered:
        component_registry = registry.get(spec.scope)
        if component_registry is None:
            raise ValueError(f"Unknown component scope {spec.scope!r} in the saved config")
        factory = component_registry.get(spec.type)
        context[spec.name] = factory(**resolve_params(spec.params, context))
    model = context[target.name]
    if not isinstance(model, torch.nn.Module):
        raise TypeError(f"Model {model_type!r} did not construct a torch module")
    model.load_state_dict(load_state(weights_path), strict=True)
    return model.cpu().eval(), ordered, context


def _seed_pipeline(mate: Any) -> None:
    seed = mate.get("seed") if isinstance(mate, dict) else None
    seed = seed if type(seed) is int else 0
    random.seed(seed)
    np.random.seed(seed % (2**32))
    torch.manual_seed(seed)


def _as_float_inputs(items: tuple[Any, ...]) -> tuple[torch.Tensor, ...]:
    converted = []
    for item in items:
        if not isinstance(item, torch.Tensor):
            raise TypeError("Selected forward inputs must be tensors")
        if item.ndim < 1:
            raise ValueError("Selected forward inputs must have a batch axis")
        converted.append(item.float() if item.is_floating_point() else item)
    return tuple(converted)


def pipeline_batch(
    request: dict[str, Any],
    model: torch.nn.Module,
    ordered: list[Any],
    context: dict[str, Any],
    scaler: Any,
    life_scaler: Any | None,
) -> dict[str, Any]:
    """Pull one real training batch and map it to the model's forward inputs."""
    import yaml

    config_path = Path(request["pipeline"]["config_path"])
    config = yaml.safe_load(config_path.read_text(encoding="utf-8"))
    if not isinstance(config, dict):
        raise ValueError("Saved experiment config is not a mapping")
    mate = config.get("mate")
    if not isinstance(mate, dict) or mate.get("experiment") != request["experiment_id"]:
        raise ValueError("Saved experiment config belongs to a different experiment")
    _seed_pipeline(mate)
    datafactories = [(spec, context[spec.name]) for spec in ordered if spec.scope == "datafactory"]
    if len(datafactories) != 1:
        raise ValueError(
            f"Saved experiment config exposes {len(datafactories)} data factories to the model; "
            "exactly one is required to produce an example batch"
        )
    factory_spec, datafactory = datafactories[0]
    if not callable(getattr(datafactory, "get_dataset_loader", None)):
        raise ValueError("Selected data factory has no get_dataset_loader method")
    kwargs: dict[str, Any] = {}
    scaler_source = "refit"
    if life_scaler is not None:
        kwargs = {"label_scaler": scaler, "life_class_scaler": life_scaler}
        scaler_source = "experiment"
    _, loader = datafactory.get_dataset_loader("train", **kwargs)
    iterator = iter(loader)
    first = next(iterator)
    second = next(iterator, None)
    names, selected = BUNDLE.select_tensor_arguments(first, model)
    inputs = _as_float_inputs(selected)
    batch_size = _batch_size(inputs)
    second_inputs: tuple[torch.Tensor, ...] | None = None
    if second is not None:
        _, second_selected = BUNDLE.select_tensor_arguments(second, model)
        converted = _as_float_inputs(second_selected)
        if _batch_size(converted) != batch_size:
            second_inputs = converted
    return {
        "names": names,
        "inputs": inputs,
        "second_inputs": second_inputs,
        "batch": first,
        "datafactory": factory_spec.type,
        "split": "train",
        "scaler_source": scaler_source,
    }


def _batch_size(inputs: tuple[torch.Tensor, ...]) -> int:
    sizes = {int(item.shape[0]) for item in inputs}
    if len(sizes) != 1:
        raise ValueError(f"Forward inputs disagree on the batch size: {sorted(sizes)}")
    size = sizes.pop()
    if size < 1:
        raise ValueError("Forward inputs have an empty batch axis")
    return size


def sample_input(
    model: torch.nn.Module, early_cycles: int, length: int
) -> tuple[torch.Tensor, ...]:
    """Historical explicit-shape fallback for experiments without a runnable pipeline."""
    names = BUNDLE.forward_input_names(model)
    if len(names) != 2:
        raise ValueError(
            "The explicit-shape fallback only knows the legacy curve/mask pair, "
            f"but this model requires {len(names)} forward inputs: {', '.join(names)}"
        )
    rng = np.random.default_rng(42)
    curves = (rng.standard_normal((3, early_cycles, 3, length)) * 0.05).astype(np.float32)
    mask = (
        np.arange(early_cycles)[None]
        < np.array([1, max(1, early_cycles // 2), early_cycles])[:, None]
    ).astype(np.float32)
    # The provider's batch collator zeroes every curve position behind the mask.
    curves *= mask[:, :, None, None]
    return torch.from_numpy(curves), torch.from_numpy(mask)


def load_scalers(request: dict[str, Any]) -> tuple[Any, Any | None, dict[str, Any]]:
    scaler = joblib.load(Path(request["scaler_path"]))
    life_path = request.get("life_class_scaler_path")
    life_scaler = joblib.load(Path(life_path)) if life_path else None
    return scaler, life_scaler, BUNDLE.scaler_plan(scaler)


def _forward_function(names: tuple[str, ...]) -> Any:
    arguments = ", ".join(names)
    namespace: dict[str, Any] = {}
    exec(  # noqa: S102 - names are provider identifiers, not user input
        f"def forward(self, {arguments}):\n    return self._predict({arguments})\n",
        namespace,
    )
    return namespace["forward"]


class DeploymentModel(torch.nn.Module):
    """Single-output graph with an optional scaler folded into inference."""

    def __init__(self, model: torch.nn.Module, plan: dict[str, Any]) -> None:
        super().__init__()
        self.model = model
        self.fold_scaler = bool(plan["foldable"])
        if self.fold_scaler:
            self.register_buffer("mean", torch.tensor(plan["mean"], dtype=torch.float32))
            self.register_buffer("scale", torch.tensor(plan["scale"], dtype=torch.float32))

    def _predict(self, *args: torch.Tensor) -> torch.Tensor:
        output = self.model(*args)
        if isinstance(output, (tuple, list)) and output:
            output = output[0]
        if not isinstance(output, torch.Tensor):
            raise TypeError("The model must return a prediction tensor")
        if output.ndim == 1:
            output = output.unsqueeze(-1)
        elif output.ndim > 2:
            output = output.flatten(start_dim=1)
        if output.ndim != 2 or output.shape[1] != 1:
            raise ValueError(
                "The model must return exactly one value per sample; "
                f"received shape {tuple(output.shape)}"
            )
        if self.fold_scaler:
            output = output * self.scale + self.mean
        return output


def wrapped_model(model: torch.nn.Module, plan: dict[str, Any], names: tuple[str, ...]) -> Any:
    wrapper = type(
        "ExportDeploymentModel",
        (DeploymentModel,),
        {"forward": _forward_function(names)},
    )
    return wrapper(model, plan).eval()


def _dynamic_batch(graph: Any, names: tuple[str, ...], batch_size: int) -> None:
    values = list(graph.graph.input) + list(graph.graph.output)
    allowed = set(names) | {OUTPUT_NAME}
    for value in values:
        if value.name not in allowed:
            continue
        dimensions = value.type.tensor_type.shape.dim
        if len(dimensions) < 1 or dimensions[0].dim_value != batch_size:
            continue
        dimensions[0].ClearField("dim_value")
        dimensions[0].dim_param = "batch"


def _set_properties(graph: Any, request: dict[str, Any], exporter: str, opset: int) -> None:
    onnx.helper.set_model_props(
        graph,
        {
            "batteryland.model": request["model_type"],
            "batteryland.precision": request["precision"],
            "batteryland.experiment": request["experiment_id"],
            "batteryland.exporter": exporter,
            "batteryland.opset": str(opset),
        },
    )


def _graph_opset(graph: Any) -> int:
    version = next(
        (item.version for item in graph.opset_import if item.domain in {"", "ai.onnx"}),
        0,
    )
    if version < MINIMUM_OPSET:
        raise ValueError(f"ONNX graph uses opset {version}, expected at least {MINIMUM_OPSET}")
    return int(version)


def export_graph(
    wrapped: torch.nn.Module,
    inputs: tuple[torch.Tensor, ...],
    names: tuple[str, ...],
    target: Path,
    request: dict[str, Any],
) -> tuple[str, int, str | None]:
    """Export with the dynamo exporter first and fall back to the legacy one."""
    dynamic_shapes = tuple({0: torch.export.Dim("batch")} for _ in inputs)
    dynamo_error: str | None = None
    exporter = "dynamo"
    try:
        torch.onnx.export(
            wrapped,
            inputs,
            target,
            dynamo=True,
            opset_version=MINIMUM_OPSET,
            input_names=list(names),
            output_names=[OUTPUT_NAME],
            dynamic_shapes=dynamic_shapes,
            external_data=False,
            do_constant_folding=True,
        )
    except Exception as error:
        dynamo_error = f"{type(error).__name__}: {error}"[:2000]
        exporter = "legacy"
        target.unlink(missing_ok=True)
        dynamic_axes = {name: {0: "batch"} for name in names} | {OUTPUT_NAME: {0: "batch"}}
        try:
            torch.onnx.export(
                wrapped,
                inputs,
                target,
                dynamo=False,
                opset_version=MINIMUM_OPSET,
                input_names=list(names),
                output_names=[OUTPUT_NAME],
                dynamic_axes=dynamic_axes,
                external_data=False,
                do_constant_folding=True,
            )
        except Exception as legacy_error:
            raise RuntimeError(
                "ONNX export failed with both exporters. "
                f"dynamo: {dynamo_error}; "
                f"legacy: {type(legacy_error).__name__}: {legacy_error}"
            ) from legacy_error
    graph = onnx.load(target)
    _dynamic_batch(graph, names, int(inputs[0].shape[0]))
    actual_inputs = tuple(value.name for value in graph.graph.input)
    if actual_inputs != names:
        raise ValueError(
            f"Exported input names {actual_inputs} differ from forward parameters {names}"
        )
    actual_outputs = tuple(value.name for value in graph.graph.output)
    if actual_outputs != (OUTPUT_NAME,):
        raise ValueError(f"Expected one ONNX output {OUTPUT_NAME!r}, got {actual_outputs}")
    opset = _graph_opset(graph)
    _set_properties(graph, request, exporter, opset)
    onnx.checker.check_model(graph, full_check=True)
    onnx.save(graph, target)
    return exporter, opset, dynamo_error


def convert_precision(source: Path, target: Path, precision: str) -> None:
    if precision == "fp32":
        target.write_bytes(source.read_bytes())
        return
    if precision == "fp16":
        from onnxruntime.quantization.onnx_model import (  # ty: ignore[unresolved-import]
            ONNXModel,
        )
        from onnxruntime.transformers.float16 import (  # ty: ignore[unresolved-import]
            convert_float_to_float16,
        )

        graph = convert_float_to_float16(onnx.load(source), keep_io_types=True)
        ONNXModel(graph).topological_sort()
        onnx.save(graph, target)
        return
    if precision == "int8":
        from onnxruntime.quantization import (  # ty: ignore[unresolved-import]
            QuantType,
            quantize_dynamic,
        )
        from onnxruntime.quantization.shape_inference import (  # ty: ignore[unresolved-import]
            quant_pre_process,
        )

        prepared = source.with_name("prepared.onnx")
        quant_pre_process(str(source), str(prepared))
        quantize_dynamic(
            str(prepared),
            str(target),
            per_channel=True,
            weight_type=QuantType.QInt8,
            use_external_data_format=False,
            extra_options={"MatMulConstBOnly": True},
        )
        prepared.unlink(missing_ok=True)
        return
    raise ValueError(f"Unsupported precision: {precision}")


def _finish_graph(
    path: Path,
    request: dict[str, Any],
    exporter: str,
    opset: int,
    names: tuple[str, ...],
    batch_size: int,
) -> None:
    graph = onnx.load(path)
    _dynamic_batch(graph, names, batch_size)
    _set_properties(graph, request, exporter, opset)
    onnx.checker.check_model(graph, full_check=True)
    onnx.save(graph, path)


def verify_export(
    target: Path,
    wrapped: torch.nn.Module,
    inputs: tuple[torch.Tensor, ...],
    alt_inputs: tuple[torch.Tensor, ...],
    names: tuple[str, ...],
    precision: str,
) -> dict[str, Any]:
    """Run ONNX Runtime on two batch sizes and compare with PyTorch."""
    session = ort.InferenceSession(str(target), providers=["CPUExecutionProvider"])

    def feed(values: tuple[torch.Tensor, ...]) -> dict[str, np.ndarray]:
        return {
            name: value.detach().cpu().numpy() for name, value in zip(names, values, strict=True)
        }

    def run(values: tuple[torch.Tensor, ...]) -> np.ndarray:
        return np.asarray(session.run([OUTPUT_NAME], feed(values))[0])

    with torch.inference_mode():
        expected = wrapped(*inputs).detach().cpu().numpy()
        expected_alt = wrapped(*alt_inputs).detach().cpu().numpy()
    results = [
        BUNDLE.verify_outputs(
            expected, run(inputs), precision=precision, batch_label="example_batch"
        ),
        BUNDLE.verify_outputs(
            expected_alt, run(alt_inputs), precision=precision, batch_label="different_batch"
        ),
    ]
    for result, values in zip(results, (inputs, alt_inputs), strict=True):
        result["batch_size"] = int(values[0].shape[0])
    return {"passed": True, "batches": results}


def _different_batch(inputs: tuple[torch.Tensor, ...]) -> tuple[torch.Tensor, ...]:
    batch_size = _batch_size(inputs)
    target = 1 if batch_size > 1 else 2
    if target < batch_size:
        return tuple(item[:target] for item in inputs)
    return tuple(torch.cat((item, item), dim=0) for item in inputs)


def _cell_ids(batch: Any, batch_size: int) -> np.ndarray | None:
    for item in batch:
        if (
            isinstance(item, (list, tuple))
            and len(item) == batch_size
            and all(isinstance(value, str) for value in item)
        ):
            return np.asarray(item, dtype=str)
    return None


def _input_metadata(names: tuple[str, ...], inputs: tuple[torch.Tensor, ...]) -> dict[str, Any]:
    return {
        name: {
            "dtype": str(value.dtype).replace("torch.", ""),
            "shape": ["batch", *[int(dimension) for dimension in value.shape[1:]]],
        }
        for name, value in zip(names, inputs, strict=True)
    }


def _preprocessing_note(pipeline: dict[str, Any] | None) -> str:
    if pipeline is None:
        return (
            "示例输入按训练配置中的曲线尺寸生成；调用方仍需按训练流程完成归一化、"
            "重采样和充放电顺序处理。"
        )
    return (
        "示例输入来自该实验自己的数据管线（"
        f"{pipeline['datafactory']}，{pipeline['split']} 划分）产生的真实批次，"
        "已包含 provider 的数据预处理与 mask 填充；导出包不重新实现预处理。"
    )


def export_model(request: dict[str, Any], output_dir: Path) -> dict[str, Any]:
    registry = configure_imports(request)
    config_path = Path(request["pipeline"]["config_path"]) if request.get("pipeline") else None
    scaler, life_scaler, plan = load_scalers(request)
    pipeline_error: str | None = None
    pipeline_meta: dict[str, Any] | None = None
    model: torch.nn.Module | None = None
    ordered: list[Any] = []
    context: dict[str, Any] = {}
    batch: Any = None
    inputs: tuple[torch.Tensor, ...] | None = None
    alt_inputs: tuple[torch.Tensor, ...] | None = None
    names: tuple[str, ...] | None = None

    if config_path is not None:
        try:
            model, ordered, context = build_from_experiment(
                config_path, request["model_type"], registry, Path(request["weights_path"])
            )
            batch_result = pipeline_batch(request, model, ordered, context, scaler, life_scaler)
            names = batch_result["names"]
            inputs = batch_result["inputs"]
            alt_inputs = batch_result["second_inputs"]
            batch = batch_result["batch"]
            pipeline_meta = {
                "used": True,
                "split": batch_result["split"],
                "batch_size": _batch_size(inputs),
                "datafactory": batch_result["datafactory"],
                "scaler_source": batch_result["scaler_source"],
            }
        except Exception as error:
            pipeline_error = f"{type(error).__name__}: {error}"[:2000]
            sys.stderr.write(f"Input pipeline unavailable, falling back: {pipeline_error}\n")
    if inputs is None:
        if request.get("early_cycles") is None or request.get("length") is None:
            detail = f" Input pipeline error: {pipeline_error}." if pipeline_error else ""
            raise ValueError(
                "Cannot produce a real example batch from the experiment pipeline, and the "
                "training configuration does not define the explicit curve dimensions "
                "(early_cycle_threshold and charge_discharge_len)." + detail
            )
        model = load_model_from_request(request, registry)
        names = BUNDLE.forward_input_names(model)
        inputs = sample_input(model, int(request["early_cycles"]), int(request["length"]))
        pipeline_meta = {
            "used": False,
            "batch_size": _batch_size(inputs),
            "fallback_reason": pipeline_error,
        }
    assert model is not None
    assert names is not None
    assert inputs is not None
    assert pipeline_meta is not None
    if alt_inputs is None or _batch_size(alt_inputs) == _batch_size(inputs):
        alt_inputs = _different_batch(inputs)
    wrapped = wrapped_model(model, plan, names)
    with torch.inference_mode():
        expected = wrapped(*inputs).detach().cpu().numpy()
    if not np.isfinite(expected).all():
        raise ValueError("The model produced non-finite predictions")

    fp32_path = output_dir / "model.fp32.onnx"
    exporter, opset, dynamo_error = export_graph(wrapped, inputs, names, fp32_path, request)
    target = output_dir / "model.onnx"
    convert_precision(fp32_path, target, request["precision"])
    fp32_path.unlink(missing_ok=True)
    _finish_graph(target, request, exporter, opset, names, _batch_size(inputs))
    verification = verify_export(target, wrapped, inputs, alt_inputs, names, request["precision"])
    max_abs = max(item["max_abs_error"] for item in verification["batches"])
    max_rel = max(item["max_relative_error"] for item in verification["batches"])

    cell_ids = _cell_ids(batch, _batch_size(inputs)) if batch is not None else None
    example = {name: value.numpy() for name, value in zip(names, inputs, strict=True)}
    if cell_ids is not None:
        example["cell_ids"] = cell_ids
    np.savez(output_dir / "example_input.npz", **example)
    np.savez(output_dir / "expected_output.npz", **{OUTPUT_NAME: expected})

    output_unit = "cycles" if plan["foldable"] else "standardized_target"
    versions = {
        "torch": torch.__version__,
        "onnx": onnx.__version__,
        "onnxruntime": ort.__version__,
        "numpy": np.__version__,
    }
    metadata = {
        "schema_version": 2,
        "kind": "batteryland-model-export",
        "model": {
            "type": request["model_type"],
            "parameters": request["model_params"],
        },
        "dataset": request.get("dataset"),
        "experiment": {
            "id": request["experiment_id"],
            "name": request.get("experiment_name"),
            "created_at": request.get("experiment_created_at"),
        },
        "inputs": _input_metadata(names, inputs),
        "output": {
            "name": OUTPUT_NAME,
            "dtype": str(expected.dtype).replace("torch.", ""),
            "shape": ["batch", *[int(dimension) for dimension in expected.shape[1:]]],
            "unit": output_unit,
        },
        "preprocessing": {
            "source": "experiment_pipeline" if pipeline_meta["used"] else "explicit_shape",
            "note": _preprocessing_note(pipeline_meta if pipeline_meta["used"] else None),
        },
        "eol_scaler": {
            "class": plan["class"],
            "applied_in_graph": plan["foldable"],
            "parameters": plan["parameters"],
            "attributes": plan["attributes"],
            "reason": plan["reason"],
            "note": (
                "标签标准化已折叠进计算图；模型输出为总寿命 cycles。"
                if plan["foldable"]
                else "模型输出为标准化空间；反标准化与属性定义的变换由调用方根据 "
                "parameters/attributes 完成。"
            ),
        },
        "pipeline": pipeline_meta,
        "source": request["source"],
        "export": {
            "format": "onnx",
            "precision": request["precision"],
            "exporter": exporter,
            "dynamo_error": dynamo_error,
            "opset": opset,
            "dynamic_batch": True,
            "created_at": datetime.now(UTC).isoformat(),
            "verification": verification,
            "max_abs_error_vs_pytorch": max_abs,
            "max_relative_error_vs_pytorch": max_rel,
            "versions": versions,
        },
        "files": {
            "model.onnx": sha256(target),
            "example_input.npz": sha256(output_dir / "example_input.npz"),
            "expected_output.npz": sha256(output_dir / "expected_output.npz"),
        },
    }
    (output_dir / "metadata.json").write_text(
        json.dumps(metadata, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
        encoding="utf-8",
    )
    return metadata


def main(request_path: Path) -> int:
    output_dir = request_path.parent
    try:
        request = json.loads(request_path.read_text(encoding="utf-8"))
        metadata = export_model(request, output_dir)
        (output_dir / "worker-result.json").write_text(
            json.dumps(
                {
                    "ok": True,
                    "exporter": metadata["export"]["exporter"],
                    "opset": metadata["export"]["opset"],
                    "verification": metadata["export"]["verification"],
                },
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )
        return 0
    except Exception as error:
        (output_dir / "worker-result.json").write_text(
            json.dumps(
                {
                    "ok": False,
                    "error": str(error),
                    "traceback": traceback.format_exc(),
                },
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )
        return 1


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: worker.py REQUEST_JSON")
    raise SystemExit(main(Path(sys.argv[1])))

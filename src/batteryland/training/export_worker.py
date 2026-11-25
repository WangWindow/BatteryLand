"""Standalone ONNX export worker, executed in the training environment."""

from __future__ import annotations

import hashlib
import json
import sys
import traceback
from datetime import UTC, datetime
from pathlib import Path

import joblib
import numpy as np
import onnx  # ty: ignore[unresolved-import]
import onnxruntime as ort  # ty: ignore[unresolved-import]
import torch  # ty: ignore[unresolved-import]
from safetensors.torch import load_file  # ty: ignore[unresolved-import]
from sklearn.preprocessing import StandardScaler

INPUT_NAMES = ("cycle_curve_data", "curve_attn_mask")
OUTPUT_NAME = "eol_cycles"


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


def load_model(request: dict) -> torch.nn.Module:
    provider_root = Path(request["provider_root"]).resolve()
    sys.path.insert(0, str(provider_root))
    from core.register.autodiscover import autodiscover_components

    autodiscover_components(("components",))
    from core.register.registryhub import R

    model_type = request["model_type"]
    factory = R.model.get(model_type)
    if factory is None:
        raise ValueError(f"Model {model_type!r} is not registered by the provider")
    if not callable(factory):
        raise TypeError(f"Model {model_type!r} is not callable")
    model = factory(**request["model_params"])
    if not isinstance(model, torch.nn.Module):
        raise TypeError(f"Model {model_type!r} did not construct a torch module")
    model.load_state_dict(load_state(Path(request["weights_path"])), strict=True)
    return model.cpu().eval()


def load_scaler(path: Path) -> StandardScaler:
    value = joblib.load(path)
    if (
        not isinstance(value, StandardScaler)
        or not value.with_mean
        or not value.with_std
        or value.n_features_in_ != 1
        or not np.isfinite([value.mean_[0], value.scale_[0]]).all()
        or value.scale_[0] <= 0
    ):
        raise ValueError("Expected the original single-feature EOL StandardScaler")
    return value


class DeploymentModel(torch.nn.Module):
    """Single-output EOL graph with the label scaler folded into inference."""

    def __init__(self, model: torch.nn.Module, mean: float, scale: float) -> None:
        super().__init__()
        self.model = model
        self.register_buffer("mean", torch.tensor(mean, dtype=torch.float32))
        self.register_buffer("scale", torch.tensor(scale, dtype=torch.float32))

    def forward(
        self, cycle_curve_data: torch.Tensor, curve_attn_mask: torch.Tensor
    ) -> torch.Tensor:
        curves = torch.where(curve_attn_mask[:, :, None, None] != 0, cycle_curve_data, 0.0)
        output = self.model(curves, curve_attn_mask)
        if isinstance(output, (tuple, list)) and output:
            output = output[0]
        if not isinstance(output, torch.Tensor):
            raise TypeError("The model must return an EOL prediction tensor")
        if output.ndim == 1:
            output = output.unsqueeze(-1)
        elif output.ndim > 2:
            output = output.flatten(start_dim=1)
        if output.ndim != 2 or output.shape[1] != 1:
            raise ValueError(
                "The model must return exactly one EOL value per sample; "
                f"received shape {tuple(output.shape)}"
            )
        return output * self.scale + self.mean


def sample_input(early_cycles: int, length: int) -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.default_rng(42)
    curves = (rng.standard_normal((3, early_cycles, 3, length)) * 0.05).astype(np.float32)
    mask = (
        np.arange(early_cycles)[None]
        < np.array([1, max(1, early_cycles // 2), early_cycles])[:, None]
    ).astype(np.float32)
    return curves, mask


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
        onnx.checker.check_model(graph, full_check=True)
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


def export_model(request: dict, output_dir: Path) -> dict:
    model = load_model(request)
    scaler = load_scaler(Path(request["scaler_path"]))
    mean = float(np.asarray(scaler.mean_).item())
    scale = float(np.asarray(scaler.scale_).item())
    wrapped = DeploymentModel(model, mean, scale).eval()
    early_cycles = int(request["early_cycles"])
    length = int(request["length"])
    if early_cycles < 1 or length < 1:
        raise ValueError("Input dimensions must be positive")
    curves, mask = sample_input(early_cycles, length)
    curves_tensor = torch.from_numpy(curves)
    mask_tensor = torch.from_numpy(mask)
    with torch.inference_mode():
        expected = wrapped(curves_tensor, mask_tensor).cpu().numpy()
    if not np.isfinite(expected).all():
        raise ValueError("The model produced non-finite EOL values")

    fp32_path = output_dir / "model.fp32.onnx"
    torch.onnx.export(
        wrapped,
        (curves_tensor, mask_tensor),
        fp32_path,
        input_names=list(INPUT_NAMES),
        output_names=[OUTPUT_NAME],
        opset_version=18,
        dynamic_axes={
            INPUT_NAMES[0]: {0: "batch"},
            INPUT_NAMES[1]: {0: "batch"},
            OUTPUT_NAME: {0: "batch"},
        },
        do_constant_folding=True,
        dynamo=False,
    )
    graph = onnx.load(fp32_path)
    onnx.helper.set_model_props(
        graph,
        {
            "batteryland.model": request["model_type"],
            "batteryland.precision": request["precision"],
            "batteryland.experiment": request["experiment_id"],
        },
    )
    onnx.checker.check_model(graph, full_check=True)
    onnx.save(graph, fp32_path)

    target = output_dir / "model.onnx"
    convert_precision(fp32_path, target, request["precision"])
    fp32_path.unlink(missing_ok=True)

    session = ort.InferenceSession(str(target), providers=["CPUExecutionProvider"])
    actual = session.run(
        [OUTPUT_NAME],
        {INPUT_NAMES[0]: curves, INPUT_NAMES[1]: mask},
    )[0]
    if actual.shape != expected.shape or not np.isfinite(actual).all():
        raise ValueError("ONNX output shape or values are invalid")
    max_error = float(np.max(np.abs(actual - expected)))
    if request["precision"] == "fp32" and not np.allclose(actual, expected, rtol=1e-4, atol=1e-4):
        raise ValueError(f"ONNX output differs from PyTorch (max abs error {max_error:.6g})")

    np.savez(
        output_dir / "example_input.npz",
        cycle_curve_data=curves,
        curve_attn_mask=mask,
        cell_ids=np.asarray(["prefix-1", "prefix-half", "prefix-full"], dtype=str),
    )
    np.savez(output_dir / "expected_output.npz", eol_cycles=expected)

    versions = {
        "torch": torch.__version__,
        "onnx": onnx.__version__,
        "onnxruntime": ort.__version__,
        "numpy": np.__version__,
    }
    metadata = {
        "schema_version": 1,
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
        "inputs": {
            INPUT_NAMES[0]: {
                "dtype": "float32",
                "shape": ["batch", early_cycles, 3, length],
            },
            INPUT_NAMES[1]: {"dtype": "float32", "shape": ["batch", early_cycles]},
        },
        "output": {
            "name": OUTPUT_NAME,
            "dtype": "float32",
            "shape": ["batch", 1],
            "unit": "cycles",
        },
        "preprocessing": {
            "note": "Input NPZ must already contain normalized, resampled training curves.",
            "mask": "1 for visible cycles from the start, 0 afterwards",
            "channels": ["V", "I", "Q"],
        },
        "eol_scaler": {"mean": mean, "scale": scale, "applied_in_graph": True},
        "source": request["source"],
        "export": {
            "format": "onnx",
            "precision": request["precision"],
            "opset": 18,
            "created_at": datetime.now(UTC).isoformat(),
            "max_abs_error_vs_pytorch": max_error,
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
        export_model(request, output_dir)
        (output_dir / "worker-result.json").write_text(
            json.dumps({"ok": True}, ensure_ascii=False) + "\n", encoding="utf-8"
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
        raise SystemExit("Usage: export_worker.py REQUEST_JSON")
    raise SystemExit(main(Path(sys.argv[1])))

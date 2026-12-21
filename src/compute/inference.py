"""Predict EOL for one NumPy array or one BatteryLife JSON cell."""

import argparse
import hashlib
import json
import math
import platform
import re
import sys
import time
from contextlib import redirect_stdout
from pathlib import Path

import numpy as np
import onnxruntime as ort


def select_device(info: dict, requested: str | None) -> tuple[str, int]:
    """Default to the first target or the device of a legacy bundle."""
    legacy = info.get("edge_device_type")
    targets = info.get("targets") or [legacy or "cpu"]
    device = requested if requested is not None else legacy or targets[0]
    if device == "cpu":
        target, index = "cpu", 0
    elif match := re.fullmatch(r"cuda(?::([0-9]+))?", device):
        target, index = "cuda", int(match[1] or 0)
    else:
        raise ValueError("Choose --device cpu or --device cuda:N (N >= 0)")
    if target not in targets:
        raise ValueError(
            f"This model supports {', '.join(targets)}. Cannot use {device}"
        )
    return target, index


def session(
    model: bytes, target: str, device_id: int = 0
) -> ort.InferenceSession:
    """Use the selected provider and refuse a silent fallback to CPU."""
    settings = ort.SessionOptions()
    settings.intra_op_num_threads = 2
    settings.inter_op_num_threads = 1
    if target == "cpu":
        provider, options = "CPUExecutionProvider", {}
    elif target == "cuda":
        provider = "CUDAExecutionProvider"
        if provider not in ort.get_available_providers():
            raise RuntimeError(
                "CUDA unavailable. Install requirements-cuda.txt "
                "in a separate environment"
            )
        options = {"device_id": device_id, "use_tf32": 0}
    else:
        raise ValueError(f"Unknown target: {target}")
    with redirect_stdout(sys.stderr):
        if target == "cuda" and hasattr(ort, "preload_dlls"):
            ort.preload_dlls()
        runtime = ort.InferenceSession(
            model, sess_options=settings, providers=[(provider, options)]
        )
    if runtime.get_providers()[0] != provider:
        raise RuntimeError(
            f"Unable to initialize {provider} on device {device_id}"
        )
    runtime.disable_fallback()
    return runtime


def predict(runtime: ort.InferenceSession, values: np.ndarray) -> float:
    inputs = runtime.get_inputs()
    if len(inputs) != 1:
        raise ValueError("Expected one signal input")
    if tuple(inputs[0].shape) != values.shape:
        raise ValueError(
            f"Expected shape {inputs[0].shape}, received {values.shape}"
        )
    if values.dtype.kind != "f" or values.dtype.itemsize != 4:
        raise ValueError("Expected float32 input")
    if not np.isfinite(values).all():
        raise ValueError("Invalid input values")
    result = runtime.run(
        None, {inputs[0].name: values.astype("f4", copy=False)}
    )
    if len(result) != 1 or result[0].shape not in {(1,), (1, 1)}:
        raise ValueError("Expected one EOL output")
    estimate = float(result[0].item())
    if not math.isfinite(estimate):
        raise ValueError("Invalid EOL output")
    return estimate


def read_input(
    path: Path, info: dict, cell_name: str | None = None
) -> np.ndarray:
    if path.suffix.lower() == ".npy":
        return np.load(path, allow_pickle=False)
    if path.suffix.lower() == ".json":
        from curves import deployment_input

        cell = json.loads(path.read_text(encoding="utf-8-sig"))
        return deployment_input(cell_name or path.stem, cell, info)
    raise ValueError("Choose an .npy input or a BatteryLife .json cell")


def benchmark(runtime: ort.InferenceSession, data: np.ndarray) -> dict:
    """Measure a warmed session, excluding input preparation and file I/O."""
    warmup, repeat = 8, 80
    for _ in range(warmup):
        predict(runtime, data)
    samples = []
    for _ in range(repeat):
        start = time.perf_counter_ns()
        predict(runtime, data)
        samples.append((time.perf_counter_ns() - start) / 1e6)
    report = {
        "architecture": platform.machine(),
        "threads": runtime.get_session_options().intra_op_num_threads,
        "warmup": warmup,
        "repeat": repeat,
        "medianMs": float(np.median(samples)),
        "p95Ms": float(np.percentile(samples, 95)),
    }
    if sys.platform == "linux":
        import resource

        # Prefer the current address space high water mark. ru_maxrss may
        # include an earlier image of the same process before exec().
        report["memorySource"] = "ru_maxrss"
        report["peakRssBytes"] = (
            resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024
        )
        try:
            for line in Path("/proc/self/status").read_text().splitlines():
                if line.startswith("VmHWM:"):
                    report["peakRssBytes"] = int(line.split()[1]) * 1024
                    report["memorySource"] = "VmHWM"
                    break
        except (OSError, IndexError, ValueError):
            pass
        try:
            for line in Path("/proc/cpuinfo").read_text().splitlines():
                if line.startswith("model name"):
                    report["cpu"] = line.partition(":")[-1].strip()[:128]
                    break
        except OSError:
            pass
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", nargs="?", type=Path)
    parser.add_argument("--cell-name", help="Original BatteryLife filename")
    devices = parser.add_mutually_exclusive_group()
    devices.add_argument(
        "--device",
        help="cpu or cuda:N (default: first target in manifest.json)",
    )
    devices.add_argument("--device-id", type=int, help=argparse.SUPPRESS)
    parser.add_argument(
        "--benchmark",
        action="store_true",
        help="Report inference latency and process peak memory usage",
    )
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    info = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    requested = (
        args.device if args.device_id is None else f"cuda:{args.device_id}"
    )
    try:
        target, device_id = select_device(info, requested)
    except ValueError as exc:
        parser.error(str(exc))
    model = (root / "model.onnx").read_bytes()
    if hashlib.sha256(model).hexdigest() != info["modelSha256"]:
        raise ValueError("Unexpected model digest")
    if args.input and args.input.suffix.lower() == ".json":
        curves = (root / "curves.py").read_bytes()
        if hashlib.sha256(curves).hexdigest() != info["preprocessingSha256"]:
            raise ValueError("Unexpected preprocessing module digest")
    elif args.cell_name:
        parser.error("--cell-name is for a BatteryLife JSON input")
    data = read_input(args.input or root / "example.npy", info, args.cell_name)
    start = time.perf_counter_ns()
    runtime = session(model, target, device_id)
    setup = (time.perf_counter_ns() - start) / 1e6
    value = predict(runtime, data)
    result = {
        "provider": runtime.get_providers()[0],
        "eol_cycles": value,
        "example": args.input is None,
    }
    if target == "cuda":
        result["device_id"] = device_id
    if args.input is None:
        reference = info["reference"]
        result["absoluteError"] = abs(value - reference)
        # The CPU provider may accumulate FP16 operators in float32.
        half = info["precision"] == "fp16"
        if not math.isclose(
            value,
            reference,
            rel_tol=1e-3 if half else 1e-5,
            abs_tol=0.1 if half else 1e-3,
        ):
            raise ValueError(f"Expected EOL near {reference}, received {value}")
    if args.benchmark:
        result["benchmark"] = {"setupMs": setup, **benchmark(runtime, data)}
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    try:
        main()
    # ONNX Runtime also raises provider-specific exception classes.
    except Exception as exc:
        sys.exit(f"Inference failed: {exc}")

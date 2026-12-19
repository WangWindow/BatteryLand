"""CPU EOL inference for the kit: one numerical array or one BatteryLife JSON cell."""

import argparse
import hashlib
import json
import math
import platform
import sys
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort


def session(model: bytes) -> ort.InferenceSession:
    """Run on CPU only. Loading bytes keeps weights inside one model file."""
    settings = ort.SessionOptions()
    settings.intra_op_num_threads = 2
    settings.inter_op_num_threads = 1
    return ort.InferenceSession(
        model, sess_options=settings, providers=["CPUExecutionProvider"]
    )


def predict(runtime: ort.InferenceSession, values: np.ndarray) -> float:
    inputs = runtime.get_inputs()
    if len(inputs) != 1 or tuple(inputs[0].shape) != values.shape:
        raise ValueError("Unexpected input shape")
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


def read_input(path: Path, shape: list[int]) -> np.ndarray:
    if path.suffix.lower() == ".npy":
        return np.load(path, allow_pickle=False)
    if path.suffix.lower() == ".json":
        from batteryland_compute.data.features import features

        cell = json.loads(path.read_text(encoding="utf-8"))
        return features(cell, shape[1], shape[3])[None]
    raise ValueError("Choose an .npy input or a BatteryLife .json cell")


def benchmark(model: bytes, data: np.ndarray) -> tuple[float, dict]:
    """Measure one warmed, batch-one CPU session, excluding file I/O."""
    start = time.perf_counter_ns()
    runtime = session(model)
    setup = (time.perf_counter_ns() - start) / 1e6
    warmup, repeat = 8, 80
    value = predict(runtime, data)
    for _ in range(warmup - 1):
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
        "setupMs": setup,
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
        except OSError, IndexError, ValueError:
            pass
        try:
            for line in Path("/proc/cpuinfo").read_text().splitlines():
                if line.startswith("model name"):
                    report["cpu"] = line.partition(":")[-1].strip()[:128]
                    break
        except OSError:
            pass
    return value, report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", nargs="?", type=Path)
    parser.add_argument(
        "--benchmark",
        action="store_true",
        help="Report CPU latency and process peak memory usage",
    )
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    info = json.loads((root / "manifest.json").read_text(encoding="utf-8"))
    model = (root / "model.onnx").read_bytes()
    if hashlib.sha256(model).hexdigest() != info["modelSha256"]:
        raise ValueError("Unexpected model digest")
    data = read_input(args.input or root / "example.npy", info["shape"])
    if args.benchmark:
        value, profile = benchmark(model, data)
    else:
        value = predict(session(model), data)
    if args.input is None and not math.isclose(
        value, info["reference"], rel_tol=1e-5, abs_tol=1e-3
    ):
        raise ValueError("EOL estimate does not match the reference")
    result = {"eol_cycles": value, "example": args.input is None}
    if args.benchmark:
        result["benchmark"] = profile
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()

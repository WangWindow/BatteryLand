"""Compute using only inputs and an operation selected by BatteryLand."""

import errno
import json
import os
import pickle
import platform
import struct
import sys
from contextlib import redirect_stdout
from pathlib import Path

# A managed environment contains only dependencies. Load this release's code
# by absolute path under -I, without importing files from a job's directory.
if not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def report_failure(error: Exception) -> None:
    """Send a short location code, never exception text or filesystem paths."""
    if sys.argv[1] not in (
        "train",
        "study-cell",
        "study-report",
        "study-embed",
        "diagnose",
        "validate",
        "export",
        "package",
        "predict",
    ):
        return
    from traceback import walk_tb

    site = "worker"
    for frame, _ in walk_tb(error.__traceback__):
        module = frame.f_globals.get("__name__", "")
        if module.startswith("batteryland_compute."):
            site = f"{module.split('.')[-1]}.{frame.f_code.co_name}"
    print(f"batteryland.failure {site} {type(error).__name__}", file=sys.stderr)


def main() -> int:
    """Only operate on the file or cache directory supplied by the server."""
    from batteryland_compute.process import guard_worker

    parent = None
    if sys.argv[1] in (
        "train",
        "weights",
        "study-cell",
        "study-embed",
        "study-report",
        "export",
        "package",
        "validate",
        "predict",
        "diagnose",
    ):
        parent = int(sys.argv[2])
    guard_worker(sys.argv[1], parent)

    if sys.argv[1] == "describe":
        from batteryland_compute.analysis.declarations import describe

        describe()
        return 0

    import numpy as np

    from batteryland_compute.data.batterylife import SourceChanged, load_cell
    from batteryland_compute.data.features import MissingSegment, feature_record
    from batteryland_compute.data.parquet import analyze_cell, read_window

    action = sys.argv[1]
    if action in ("train", "diagnose", "export", "weights", "study-embed"):
        import torch

        if not os.environ.get("CUDA_VISIBLE_DEVICES"):
            return 18
        try:
            if not torch.cuda.is_available() or torch.cuda.device_count() != 1:
                return 18
            torch.cuda.init()
        except RuntimeError:
            return 18
    # Summary-only scans never use Parquet. Skip Polars for these files.
    table_errors = ()
    if action in (
        "info",
        "windows",
        "decode",
        "study-report",
        "study-cell",
        "study-embed",
    ):
        import polars as pl

        table_errors = (pl.exceptions.PolarsError,)
    try:
        if action == "info":
            result = {
                "python": platform.python_version(),
                "polars": pl.__version__,
                "numpy": np.__version__,
            }
            if sys.argv[2] == "inference":
                import onnx
                import onnxruntime

                result["onnx"] = onnx.__version__
                result["onnxruntime"] = onnxruntime.__version__
            if sys.argv[2] == "training":
                from importlib.metadata import PackageNotFoundError, version

                import torch

                from batteryland_compute.models.cycle import check_catalog

                check_catalog()
                result["torch"] = torch.__version__
                if not torch.version.cuda:
                    return 18
                if (
                    os.environ.get("CUDA_VISIBLE_DEVICES")
                    and not torch.cuda.is_available()
                ):
                    return 19
                result["cuda"] = torch.version.cuda
                # Each task checks only the optional libraries it uses.
                packages = {}
                for name in sys.argv[3:]:
                    try:
                        packages[name] = version(name)
                    except PackageNotFoundError:
                        continue
                result["packages"] = packages
                if "flwr" in packages:
                    result["flower"] = packages["flwr"]
        elif action == "weights":
            from batteryland_compute.models.checkpoint import (
                InvalidWeight,
                check,
            )

            try:
                check()
            except InvalidWeight as error:
                print(str(error))
                return 20
            return 0
        elif action == "export":
            from batteryland_compute.export.edge import export

            with redirect_stdout(sys.stderr):
                export()
            return 0
        elif action == "package":
            from batteryland_compute.export.bundle import package

            package()
            return 0
        elif action in ("validate", "predict"):
            from batteryland_compute.export.portable import (
                InvalidModel,
                evaluate,
                validate,
            )

            try:
                validate() if action == "validate" else evaluate()
            except InvalidModel as error:
                print(str(error))
                return 17
            return 0
        elif action == "diagnose":
            from batteryland_compute.training.domains import analyze

            analyze()
            return 0
        elif action == "train":
            from batteryland_compute.training.eol import run

            if not Path("context.json").is_file():
                return 2
            try:
                # Allow only structured progress in the server protocol.
                with redirect_stdout(sys.stderr):
                    run()
            except torch.OutOfMemoryError:
                return 19
            return 0
        elif action == "study-cell":
            from batteryland_compute.analysis.study_cells import extract

            return 0 if extract(sys.argv[3], *map(int, sys.argv[4:])) else 17
        elif action == "study-embed":
            from batteryland_compute.analysis.study_embeddings import encode

            encode()
            return 0
        elif action == "study-report":
            from batteryland_compute.analysis.study_report import compare

            compare()
            return 0
        elif action == "features":
            record = feature_record(
                load_cell(sys.stdin.buffer, sys.argv[2]),
                int(sys.argv[3]),
                int(sys.argv[4]),
            )
            sys.stdout.buffer.write(record)
            return 0
        elif action in ("decode", "inspect"):
            # stdin is a read-only regular file already opened by the server.
            result = analyze_cell(
                load_cell(sys.stdin.buffer, sys.argv[2]),
                write_signals=action == "decode",
            )
        elif action == "windows":
            from batteryland_compute.analysis.incremental import incremental

            for line in sys.stdin.buffer:
                query = json.loads(line)
                result = (
                    incremental(**query)
                    if "phase" in query
                    else read_window(**query)
                )
                print(json.dumps(result, allow_nan=False), flush=True)
            return 0
        else:
            return 2
        print(json.dumps(result, allow_nan=False, separators=(",", ":")))
        return 0
    except MissingSegment as error:
        print(json.dumps({"cycle": error.cycle, "phase": error.phase}))
        return 15
    except SourceChanged:
        return 11
    except MemoryError:
        return 13
    except OSError as error:
        if action == "windows" and error.errno == errno.ENOENT:
            return 14
        if error.errno in (errno.ENOSPC, getattr(errno, "EDQUOT", -1)):
            return 12
        raise
    except (
        EOFError,
        ValueError,
        TypeError,
        OverflowError,
        RecursionError,
        struct.error,
        pickle.UnpicklingError,
        *table_errors,
    ) as error:
        report_failure(error)
        return 14 if action == "windows" else 10


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        if sys.argv[1] == "info" and isinstance(error, ImportError):
            if isinstance(error, ModuleNotFoundError) and error.name:
                print(error.name)
            sys.exit(21)
        if sys.argv[1] in (
            "train",
            "study-cell",
            "study-report",
            "study-embed",
            "diagnose",
            "validate",
            "export",
            "package",
            "predict",
        ):
            report_failure(error)
            sys.exit(1)
        raise

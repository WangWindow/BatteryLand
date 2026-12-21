"""Data analysis for BatteryLand, driven by the server.

Experiments, ONNX models and model weights belong to deeplatform. The
analysis reads cells, builds signal windows and extracts the features
of the domain diagnosis and the studies. Only the file or cache
directory supplied by the server is read.
"""

import errno
import json
import os
import pickle
import platform
import struct
import sys
from importlib import import_module
from pathlib import Path

# A managed environment contains only dependencies. Load this release's code
# by absolute path under -I, without importing files from a job's directory.
if not __package__:
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


def report_failure(error: Exception) -> None:
    """Send a short location code, never exception text or filesystem paths."""
    if sys.argv[1] not in (
        "study-cell",
        "study-report",
        "study-embed",
        "diagnose",
    ):
        return
    from traceback import walk_tb

    site = "worker"
    for frame, _ in walk_tb(error.__traceback__):
        module = frame.f_globals.get("__name__", "")
        if module.startswith("compute."):
            site = f"{module.split('.')[-1]}.{frame.f_code.co_name}"
    print(f"batteryland.failure {site} {type(error).__name__}", file=sys.stderr)


def load_library(name: str):
    """Identify a failing native import even if it terminates Python."""
    if sys.argv[1] == "info":
        print(f"batteryland.loading {name}", file=sys.stderr, flush=True)
    return import_module(name)


def main() -> int:
    """Only operate on the file or cache directory supplied by the server."""
    from compute.process import guard_worker

    parent = None
    if sys.argv[1] in (
        "study-cell",
        "study-embed",
        "study-report",
        "diagnose",
        "inspect-stream",
    ):
        parent = int(sys.argv[2])
    guard_worker(sys.argv[1], parent)

    np = load_library("numpy")

    from compute.data.batterylife import SourceChanged, load_cell
    from compute.data.parquet import analyze_cell, read_window

    action = sys.argv[1]
    if action in ("study-embed", "diagnose"):
        torch = load_library("torch")

        if not torch.cuda.is_available():
            return 18
    if action in ("features", "study-cell", "study-embed", "diagnose"):
        sys.path.insert(0, os.environ["BATTERYLAND_PLATFORM"])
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
        pl = load_library("polars")

        table_errors = (pl.exceptions.PolarsError,)
    try:
        if action == "info":
            result = {
                "python": platform.python_version(),
                "polars": pl.__version__,
                "numpy": np.__version__,
            }
            if sys.argv[2] == "training":
                from importlib.metadata import PackageNotFoundError, version

                torch = load_library("torch")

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
        elif action == "diagnose":
            from compute.analysis.domains import analyze

            analyze()
            return 0
        elif action == "study-cell":
            from compute.analysis.study_cells import extract

            return (
                0
                if extract(sys.argv[3], sys.argv[4], *map(int, sys.argv[5:]))
                else 17
            )
        elif action == "study-embed":
            from compute.analysis.study_embeddings import encode

            encode()
            return 0
        elif action == "study-report":
            from compute.analysis.study_report import compare

            compare()
            return 0
        elif action == "features":
            from components.datafactory.curves import MissingSegment

            from compute.data.features import feature_record

            try:
                record = feature_record(
                    load_cell(sys.stdin.buffer, sys.argv[2]),
                    sys.argv[3],
                    int(sys.argv[4]),
                    int(sys.argv[5]),
                )
            except MissingSegment as error:
                print(json.dumps({"cycle": error.cycle, "phase": error.phase}))
                return 15
            sys.stdout.buffer.write(record)
            return 0
        elif action in ("decode", "inspect"):
            # stdin is a read-only regular file already opened by the server.
            result = analyze_cell(
                load_cell(sys.stdin.buffer, sys.argv[2]),
                write_signals=action == "decode",
            )
        elif action == "inspect-stream":
            from compute.data.batterylife import read_record

            stream = sys.stdin.buffer
            while header := stream.readline(128):
                digest, size = header.decode("ascii").split()
                result = analyze_cell(
                    read_record(stream, int(size), digest), write_signals=False
                )
                print(
                    json.dumps(result, allow_nan=False, separators=(",", ":")),
                    flush=True,
                )
            return 0
        elif action == "windows":
            from compute.analysis.incremental import incremental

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
            "study-cell",
            "study-report",
            "study-embed",
            "diagnose",
        ):
            report_failure(error)
            sys.exit(1)
        raise

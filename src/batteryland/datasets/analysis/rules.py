"""Pure BatteryLife computations shared by the legacy pages and the analysis worker.

The functions here only read a trusted cell file or transform its in-memory data.
They never touch the database or the HTTP layer, so the standalone worker and the
API process can exercise exactly the same implementation.
"""

from __future__ import annotations

import hashlib
import lzma
import math
import pickle
from pathlib import Path
from statistics import median

import numpy as np

MAGIC = "BatteryLife-display-BLQ1"
SUFFIX = ".pkl.xz"
SCHEMA_VERSION = 2
MAX_SAMPLE_POINTS = 1800
MAX_TRAJECTORY_POINTS = 600
STEPS = {
    "time_in_s": 0.1,
    "voltage_in_V": 0.0001,
    "current_in_A": 0.0001,
    "charge_capacity_in_Ah": 0.000001,
    "discharge_capacity_in_Ah": 0.000001,
    "temperature_in_C": 0.01,
}
META_FIELDS = (
    "form_factor",
    "anode_material",
    "cathode_material",
    "electrolyte_material",
    "nominal_capacity_in_Ah",
    "charge_protocol",
    "discharge_protocol",
    "SOC_interval",
    "max_voltage_limit_in_V",
    "min_voltage_limit_in_V",
)
CYCLE_FIELDS = (
    "time_in_s",
    "voltage_in_V",
    "current_in_A",
    "charge_capacity_in_Ah",
    "discharge_capacity_in_Ah",
    "temperature_in_C",
)
BIN_V = 0.005
SMOOTH_BINS = 5
MIN_SAMPLES = 30
MIN_DERIVATIVE_BINS = 20
MIN_VOLTAGE_SPAN = 0.10
CURRENT_TOLERANCE = 0.10


def finite_number(value):
    try:
        number = float(value)
    except TypeError, ValueError:
        return None
    return number if math.isfinite(number) else None


def max_finite(values):
    if values is None:
        return None
    try:
        iterator = iter(values)
    except TypeError:
        return None
    result = None
    for value in iterator:
        number = finite_number(value)
        if number is not None and (result is None or number > result):
            result = number
    return result


def finite_extrema(values):
    """Measure the complete original sequence, independent of plot sampling."""
    if values is None or isinstance(values, (str, bytes, dict)):
        return {"count": 0, "min": None, "max": None}
    try:
        iterator = iter(values)
    except TypeError:
        return {"count": 0, "min": None, "max": None}
    count, low, high = 0, None, None
    for raw in iterator:
        value = finite_number(raw)
        if value is None:
            continue
        count += 1
        low = value if low is None else min(low, value)
        high = value if high is None else max(high, value)
    return {"count": count, "min": low, "max": high}


def cycle_features(fields):
    measures = {
        key: finite_extrema(fields.get(key))
        for key in (
            "voltage_in_V",
            "current_in_A",
            "temperature_in_C",
            "discharge_capacity_in_Ah",
            "charge_capacity_in_Ah",
        )
    }
    voltage, current = measures["voltage_in_V"], measures["current_in_A"]
    temperature = measures["temperature_in_C"]
    discharge, charge = measures["discharge_capacity_in_Ah"], measures["charge_capacity_in_Ah"]
    return {
        "basis": "all_original_samples",
        "voltage_valid_points": voltage["count"],
        "voltage_min_V": voltage["min"],
        "voltage_max_V": voltage["max"],
        "voltage_span_V": voltage["max"] - voltage["min"] if voltage["count"] >= 2 else None,
        "current_valid_points": current["count"],
        "current_abs_peak_A": max(abs(current["min"]), abs(current["max"]))
        if current["count"]
        else None,
        "temperature_valid_points": temperature["count"],
        "temperature_min_C": temperature["min"],
        "temperature_max_C": temperature["max"],
        "temperature_span_C": temperature["max"] - temperature["min"]
        if temperature["count"] >= 2
        else None,
        "discharge_capacity_valid_points": discharge["count"],
        "max_discharge_capacity_Ah": discharge["max"],
        "charge_capacity_valid_points": charge["count"],
        "max_charge_capacity_Ah": charge["max"],
    }


def json_value(value):
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        return finite_number(value)
    if isinstance(value, (list, tuple)):
        return [json_value(item) for item in value]
    if hasattr(value, "item"):
        return json_value(value.item())
    return str(value)


def metadata_value(value):
    """Normalise metadata while keeping nested protocol stages as JSON objects."""
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float):
        return finite_number(value)
    if isinstance(value, (list, tuple)):
        return [metadata_value(item) for item in value]
    if isinstance(value, dict):
        return {str(key): metadata_value(item) for key, item in value.items()}
    if hasattr(value, "item"):
        return metadata_value(value.item())
    return str(value)


def logical_name(path: Path) -> str:
    """Keep the original .pkl identity for labels, links, and catalog keys."""
    name = path.name
    if name.endswith(SUFFIX):
        return name[:-3]
    if name.endswith(".pkl"):
        return name
    raise ValueError(f"Not a BatteryLife cell file: {name}")


def cell_files(folder: Path):
    """Yield one file per logical cell, preferring the original if both exist."""
    paths = {logical_name(path): path for path in folder.glob(f"*{SUFFIX}")}
    paths.update({path.name: path for path in folder.glob("*.pkl")})
    for name in sorted(paths):
        yield paths[name]


def resolve_cell_path(root: Path, source: str, name: str) -> Path:
    if Path(name).name != name or not name.endswith(".pkl"):
        raise ValueError("Invalid logical cell name")
    folder = root / source
    original = folder / name
    if original.is_file():
        return original
    compressed = folder / f"{name}.xz"
    if compressed.is_file():
        return compressed
    raise FileNotFoundError(original)


def _decode_series(value, step):
    count, first, code, payload = value
    if not isinstance(count, int) or count < 1 or code not in ("i4", "i8"):
        raise ValueError("Invalid BLQ1 series header")
    width = 4 if code == "i4" else 8
    if len(payload) != (count - 1) * width:
        raise ValueError("Invalid BLQ1 series length")
    delta = np.frombuffer(payload, dtype=f"<{code}").astype(np.int64)
    numbers = np.empty(count, dtype=np.int64)
    numbers[0] = first
    numbers[1:] = delta
    np.cumsum(numbers, out=numbers)
    return (numbers.astype(np.float64) * step).tolist()


def load_cell(path: Path):
    """Return the nested dictionary shape the BatteryLife Web app consumes."""
    if path.name.endswith(SUFFIX):
        with lzma.open(path, "rb") as stream:
            magic, data = pickle.load(stream)
        if magic != MAGIC:
            raise ValueError(f"Unsupported compressed BatteryLife format: {path}")
        for cycle in data["cycle_data"]:
            for field, step in STEPS.items():
                value = cycle.get(field)
                if isinstance(value, dict) and "__blq1__" in value:
                    cycle[field] = _decode_series(value["__blq1__"], step)
        return data
    with path.open("rb") as stream:
        return pickle.load(stream)


def load_cell_with_digest(path: Path) -> tuple[dict, str]:
    """Load a cell and hash the same bytes; uncompressed files are read once."""
    if path.name.endswith(SUFFIX):
        return load_cell(path), file_sha256(path)
    payload = path.read_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    return pickle.loads(payload), digest


def require_cycle_data(data) -> list:
    if not isinstance(data, dict) or not isinstance(data.get("cycle_data"), list):
        raise ValueError("Battery file does not match the expected BatteryLife format")
    return data["cycle_data"]


def file_sha256(path: Path) -> str:
    """Hash the raw bytes so byte-identical copies share one analysis."""
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def cycle_rows(cycle_data: list) -> list[list]:
    """Return [number, max discharge Ah, max charge Ah] for each cycle."""
    rows = []
    for index, cycle in enumerate(cycle_data):
        number = finite_number(cycle.get("cycle_number"))
        rows.append(
            [
                int(number) if number is not None else index + 1,
                max_finite(cycle.get("discharge_capacity_in_Ah")),
                max_finite(cycle.get("charge_capacity_in_Ah")),
            ]
        )
    return rows


def cell_summary(data: dict, source: str, name: str, label) -> dict:
    """Build the summary the legacy /api/summary route returns."""
    cycles = cycle_rows(require_cycle_data(data))
    first_discharge = next((row[1] for row in cycles if row[1] is not None and row[1] > 0), None)
    nominal = finite_number(data.get("nominal_capacity_in_Ah"))
    soc = data.get("SOC_interval")
    soc_width = None
    if isinstance(soc, (list, tuple)) and len(soc) >= 2:
        start, stop = finite_number(soc[0]), finite_number(soc[1])
        if start is not None and stop is not None and stop > start:
            soc_width = stop - start
    nominal_window = nominal * soc_width if nominal is not None and soc_width is not None else None
    return {
        "source": source,
        "name": name,
        "label": finite_number(label),
        "cycle_count": len(cycles),
        "cycles": cycles,
        "first_discharge_ah": first_discharge,
        "nominal_window_ah": nominal_window,
        "metadata": {field: json_value(data.get(field)) for field in META_FIELDS},
    }


def cycle_sample(cycle: dict, index: int, max_points: int = MAX_SAMPLE_POINTS) -> dict:
    """Return one cycle with a uniform sample capped near ``max_points``."""
    fields = {name: cycle.get(name) for name in CYCLE_FIELDS}
    features = cycle_features(fields)
    point_count = max((len(v) for v in fields.values() if hasattr(v, "__len__")), default=0)
    if point_count == 0:
        return {
            "index": index,
            "number": json_value(cycle.get("cycle_number", index + 1)),
            "point_count": 0,
            "sample_indices": [],
            "duration_min": None,
            "points": [],
            "time_unit": "sample",
            "features": features,
        }

    # Uniform sampling keeps the browser responsive on unusually long cycles.
    step = max(1, math.ceil(point_count / max(1, max_points)))
    selected = list(range(0, point_count, step))
    if selected[-1] != point_count - 1:
        selected.append(point_count - 1)
    times = fields["time_in_s"]
    valid_time = times is not None and len(times) == point_count
    first_time = finite_number(times[0]) if valid_time else None
    last_time = finite_number(times[-1]) if valid_time else None
    duration_min = (
        (last_time - first_time) / 60
        if first_time is not None and last_time is not None and last_time >= first_time
        else None
    )
    points = []
    for i in selected:
        t = finite_number(times[i]) if valid_time else None
        x = ((t - first_time) / 60 if t is not None else None) if first_time is not None else i
        row = [x]
        for name in CYCLE_FIELDS[1:]:
            values = fields[name]
            row.append(finite_number(values[i]) if values is not None and i < len(values) else None)
        points.append(row)
    return {
        "index": index,
        "number": json_value(cycle.get("cycle_number", index + 1)),
        "point_count": point_count,
        "sample_indices": selected,
        "duration_min": duration_min,
        "time_unit": "min" if first_time is not None else "sample",
        "points": points,
        "features": features,
    }


def vector_length(array):
    if array is None or isinstance(array, (str, bytes, dict)):
        return None
    try:
        return len(array)
    except TypeError, ValueError:
        return None


def unavailable(reason, samples=0, voltage_span=0, bins=0):
    return {
        "status": "unavailable",
        "reason": reason,
        "sample_count": samples,
        "voltage_span_V": round(voltage_span, 4),
        "voltage_range_V": None,
        "derivative_bins": bins,
        "points": [],
    }


def phase_curve(cycle, phase):
    """Use one continuous, near-constant-current phase; never join disjoint runs."""
    keys = (
        "time_in_s",
        "voltage_in_V",
        "current_in_A",
        "charge_capacity_in_Ah" if phase == "charge" else "discharge_capacity_in_Ah",
    )
    arrays = [cycle.get(key) for key in keys]
    lengths = [vector_length(array) for array in arrays]
    if any(length is None for length in lengths):
        return unavailable("缺少时间、电压、电流或该阶段容量采样")
    count = lengths[0]
    if count < MIN_SAMPLES or any(length != count for length in lengths):
        return unavailable("采样数组长度不一致，或总采样少于 30 点")

    rows = [tuple(finite_number(array[i]) for array in arrays) for i in range(count)]
    peak_current = max((abs(row[2]) for row in rows if row[2] is not None), default=0)
    minimum_current = max(1e-9, peak_current * 0.02)
    runs = []
    run = []
    invalid_time = False

    def close_run():
        nonlocal run
        if run:
            runs.append(run)
        run = []

    for left, right in zip(rows, rows[1:], strict=False):
        if any(value is None for value in left + right):
            close_run()
            continue
        t0, v0, i0, q0 = left
        t1, v1, i1, q1 = right
        if t1 <= t0:
            invalid_time = True
            close_run()
            continue
        same_current = abs(i0) >= minimum_current and abs(i1) >= minimum_current and i0 * i1 > 0
        voltage_step = v1 - v0 if phase == "charge" else v0 - v1
        capacity_step = q1 - q0
        if not same_current or voltage_step < -BIN_V or capacity_step < -1e-9:
            close_run()
            continue
        if run and (
            run[-1] != left or abs(abs(i1) - abs(run[0][2])) > CURRENT_TOLERANCE * abs(run[0][2])
        ):
            close_run()
        if not run:
            run = [left]
        run.append(right)
    close_run()

    best = None
    max_samples = max((len(run) for run in runs), default=0)
    max_span = max(
        (
            max(row[1] for row in run) - min(row[1] for row in run)
            for run in runs
            if len(run) >= MIN_SAMPLES
        ),
        default=0,
    )
    max_bins = 0
    for run in runs:
        if len(run) < MIN_SAMPLES:
            continue
        magnitudes = [abs(row[2]) for row in run]
        typical = median(magnitudes)
        if any(abs(current - typical) > CURRENT_TOLERANCE * typical for current in magnitudes):
            continue
        span = max(row[1] for row in run) - min(row[1] for row in run)
        if span < MIN_VOLTAGE_SPAN or max(row[3] for row in run) <= min(row[3] for row in run):
            continue
        buckets = {}
        for _, voltage, _, capacity in run:
            index = math.floor(voltage / BIN_V + 0.5)
            buckets.setdefault(index, []).append(capacity)
        capacity_by_bin = {index: median(values) for index, values in buckets.items()}
        indices = sorted(capacity_by_bin)
        derivative_runs = []
        derivative_run = []
        for low, high in zip(indices, indices[1:], strict=False):
            difference = (
                (capacity_by_bin[high] - capacity_by_bin[low])
                if phase == "charge"
                else (capacity_by_bin[low] - capacity_by_bin[high])
            )
            if high != low + 1 or difference < -1e-9:
                if derivative_run:
                    derivative_runs.append(derivative_run)
                derivative_run = []
                continue
            derivative_run.append([(low + 0.5) * BIN_V, difference / BIN_V])
        if derivative_run:
            derivative_runs.append(derivative_run)
        longest = max(derivative_runs, key=len, default=[])
        max_bins = max(max_bins, len(longest))
        if len(longest) < MIN_DERIVATIVE_BINS:
            continue
        score = (len(longest), span, len(run))
        if best is None or score > best[0]:
            best = (score, run, longest)

    if best is None:
        if max_samples < MIN_SAMPLES:
            reason = "近恒流连续段不足 30 个有效采样点"
            if invalid_time:
                reason += "；记录中还存在重复或倒退的时间戳"
        elif max_span < MIN_VOLTAGE_SPAN:
            reason = "近恒流段电压覆盖不足 0.10 V"
        else:
            reason = "5 mV 分箱后，连续有效差分不足 20 个；可能存在采样稀疏、噪声或工况切换"
        return unavailable(reason, max_samples, max_span, max_bins)

    _, selected, values = best
    smoothed = []
    half_window = SMOOTH_BINS // 2
    for index, (voltage, _) in enumerate(values):
        nearby = [row[1] for row in values[max(0, index - half_window) : index + half_window + 1]]
        smoothed.append([round(voltage, 5), round(sum(nearby) / len(nearby), 6)])
    return {
        "status": "ready",
        "reason": None,
        "sample_count": len(selected),
        "voltage_span_V": round(
            max(row[1] for row in selected) - min(row[1] for row in selected), 4
        ),
        "voltage_range_V": [
            round(min(row[1] for row in selected), 4),
            round(max(row[1] for row in selected), 4),
        ],
        "derivative_bins": len(values),
        "points": smoothed,
    }


def incremental_method():
    return {
        "basis": "all_original_samples",
        "voltage_bin_V": BIN_V,
        "smoothing_bins": SMOOTH_BINS,
        "minimum_samples": MIN_SAMPLES,
        "minimum_derivative_bins": MIN_DERIVATIVE_BINS,
        "current_tolerance_fraction": CURRENT_TOLERANCE,
        "discharge_sign": "-dQ/dV",
    }


def incremental_capacity(cycle):
    times = cycle.get("time_in_s")
    currents = cycle.get("current_in_A")
    if vector_length(times) is not None and vector_length(times) == vector_length(currents):
        peak = max(
            (abs(number) for raw in currents if (number := finite_number(raw)) is not None),
            default=0,
        )
        cutoff = max(1e-9, peak * 0.02)
        signs = {}
        for raw_time, raw_current in zip(times, currents, strict=False):
            time, current = finite_number(raw_time), finite_number(raw_current)
            if time is None or current is None or abs(current) < cutoff:
                continue
            signs[time] = signs.get(time, 0) | (1 if current > 0 else 2)
        if sum(value == 3 for value in signs.values()) >= 10:
            reason = "至少 10 个时间戳同时记录相反方向电流，无法可靠分离充放电阶段"
            return {
                "method": incremental_method(),
                "charge": unavailable(reason),
                "discharge": unavailable(reason),
            }
    return {
        "method": incremental_method(),
        "charge": phase_curve(cycle, "charge"),
        "discharge": phase_curve(cycle, "discharge"),
    }


def cycle_incremental(cycle: dict, index: int) -> dict:
    number = json_value(cycle.get("cycle_number", index + 1))
    return {"index": index, "number": number, **incremental_capacity(cycle)}


def _thin_segment(segment, budget):
    if len(segment) <= budget:
        return segment
    if budget <= 2:
        return [segment[0], segment[-1]]
    if budget == 3:
        return [segment[0], segment[len(segment) // 2], segment[-1]]
    buckets = (budget - 2) // 2
    result = [segment[0]]
    for bucket in range(buckets):
        start = 1 + (bucket * (len(segment) - 2)) // buckets
        end = 1 + ((bucket + 1) * (len(segment) - 2)) // buckets
        part = segment[start:end]
        low = min(range(len(part)), key=lambda i: part[i][1])
        high = max(range(len(part)), key=lambda i: part[i][1])
        for index in sorted({low, high}):
            result.append(part[index])
    result.append(segment[-1])
    return result


def trajectory_points(summary):
    """Return sampled relative discharge capacity, preserving missing-cycle gaps."""
    baseline = summary.get("first_discharge_ah")
    if not isinstance(baseline, (int, float)) or not math.isfinite(baseline) or baseline <= 0:
        return None, "缺少有效的首个放电容量"
    segments, segment = [], []
    for row in summary["cycles"]:
        cycle, capacity = row[:2]
        valid = (
            isinstance(cycle, (int, float))
            and math.isfinite(cycle)
            and isinstance(capacity, (int, float))
            and math.isfinite(capacity)
            and capacity >= 0
        )
        if valid:
            segment.append([int(cycle), round(capacity / baseline * 100, 4)])
        elif segment:
            segments.append(segment)
            segment = []
    if segment:
        segments.append(segment)
    valid_count = sum(map(len, segments))
    if valid_count < 2:
        return None, "有效放电容量点少于两个"
    separators = max(0, len(segments) - 1)
    available = max(2, MAX_TRAJECTORY_POINTS - separators)
    if sum(min(2, len(part)) for part in segments) > available:
        return None, "容量记录断点过多，无法在展示上限内保留全部记录段"
    if valid_count > available:
        minimum = [min(2, len(part)) for part in segments]
        extra = max(0, available - sum(minimum))
        remaining = [len(part) - floor for part, floor in zip(segments, minimum, strict=False)]
        total_remaining = sum(remaining)
        budgets = [
            floor + (extra * rest // total_remaining if total_remaining else 0)
            for floor, rest in zip(minimum, remaining, strict=False)
        ]
        while sum(budgets) < available:
            candidate = max(
                (i for i in range(len(segments)) if budgets[i] < len(segments[i])),
                key=lambda i: len(segments[i]) - budgets[i],
                default=None,
            )
            if candidate is None:
                break
            budgets[candidate] += 1
        segments = [
            _thin_segment(part, budget) for part, budget in zip(segments, budgets, strict=False)
        ]
    points = []
    for part in segments:
        if points:
            points.append(None)
        points.extend(part)
    return points, None


def trajectory_arrays(summary) -> dict:
    """Encode trajectory points as parallel cycle/relative arrays with null gaps."""
    points, _ = trajectory_points(summary)
    if not points:
        return {"cycle": [], "relative": []}
    return {
        "cycle": [None if point is None else point[0] for point in points],
        "relative": [None if point is None else point[1] for point in points],
    }


def analysis_payload(data: dict, source: str, name: str, label) -> dict:
    """Compute everything the platform stores for one analyzed cell."""
    summary = cell_summary(data, source, name, label)
    return {
        "status": "ready",
        "cycles": {
            "number": [row[0] for row in summary["cycles"]],
            "discharge_ah": [row[1] for row in summary["cycles"]],
            "charge_ah": [row[2] for row in summary["cycles"]],
        },
        "trajectory": trajectory_arrays(summary),
        "first_discharge_ah": summary["first_discharge_ah"],
        "nominal_window_ah": summary["nominal_window_ah"],
        "cycle_count": summary["cycle_count"],
        "metadata": {field: metadata_value(data.get(field)) for field in META_FIELDS},
    }

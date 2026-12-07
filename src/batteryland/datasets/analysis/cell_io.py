"""Read trusted BatteryLife cell files and identify their logical names."""

from __future__ import annotations

import hashlib
import lzma
import pickle
from pathlib import Path

import numpy as np

MAGIC = "BatteryLife-display-BLQ1"
SUFFIX = ".pkl.xz"
STEPS = {
    "time_in_s": 0.1,
    "voltage_in_V": 0.0001,
    "current_in_A": 0.0001,
    "charge_capacity_in_Ah": 0.000001,
    "discharge_capacity_in_Ah": 0.000001,
    "temperature_in_C": 0.01,
}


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

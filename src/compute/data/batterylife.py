"""Decode trusted BatteryLife records in acquisition order."""

import hashlib
import io
import os
import pickle
import stat
import struct
from typing import BinaryIO

from .signals import number

_MAX_BYTES = 512 * 1024**2
_MAX_CYCLES = 100_000


class SourceChanged(Exception):
    """The bytes supplied to the reader differ from the indexed snapshot."""


class _ScalarType:
    """Represent only the numeric dtype descriptors found in BatteryLife."""

    __slots__ = ("code", "order")

    def __init__(self, dtype: str, *_flags: object):
        formats = {
            "f2": "e",
            "f4": "f",
            "f8": "d",
            "i1": "b",
            "i2": "h",
            "i4": "i",
            "i8": "q",
            "u1": "B",
            "u2": "H",
            "u4": "I",
            "u8": "Q",
        }
        if not isinstance(dtype, str) or dtype not in formats:
            raise pickle.UnpicklingError("Unsupported scalar type")
        self.code = formats[dtype]
        self.order = "="

    def __setstate__(self, state: tuple):
        if not isinstance(state, tuple) or len(state) < 2:
            raise pickle.UnpicklingError("Invalid dtype state")
        if state[1] not in ("<", ">", "=", "|"):
            raise pickle.UnpicklingError("Invalid byte order")
        self.order = "=" if state[1] == "|" else state[1]


def _numeric_scalar(dtype: _ScalarType, raw: bytes) -> int | float:
    if type(dtype) is not _ScalarType or not isinstance(raw, bytes):
        raise pickle.UnpicklingError("Invalid numeric scalar")
    return struct.unpack(dtype.order + dtype.code, raw)[0]


class _CellReader(pickle.Unpickler):
    """Accept numeric scalars. The caller must still trust the source."""

    def find_class(self, module: str, name: str):
        if (module, name) == ("numpy", "dtype"):
            return _ScalarType
        if name == "scalar" and module in (
            "numpy.core.multiarray",
            "numpy._core.multiarray",
        ):
            return _numeric_scalar
        raise pickle.UnpicklingError("Unsupported object in BatteryLife file")


def load_cell(stream: BinaryIO, expected_digest: str) -> dict:
    """Verify the exact input bytes before interpreting a trusted pickle."""
    info = os.fstat(stream.fileno())
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= _MAX_BYTES:
        raise ValueError("Invalid input size")
    stream.seek(0)
    return read_record(stream, info.st_size, expected_digest)


def read_record(stream: BinaryIO, size: int, expected_digest: str) -> dict:
    """Consume exactly one checked record from a file or a framed input pipe."""
    if not 0 < size <= _MAX_BYTES:
        raise ValueError("Invalid input size")
    payload = stream.read(size)
    if len(payload) != size:
        raise SourceChanged
    if hashlib.sha256(payload).hexdigest() != expected_digest:
        raise SourceChanged
    data = _CellReader(io.BytesIO(payload)).load()
    cycles = data.get("cycle_data") if isinstance(data, dict) else None
    if not isinstance(cycles, list) or not 0 < len(cycles) <= _MAX_CYCLES:
        raise ValueError("Invalid cycle_data")
    return data


def metadata(cell: dict) -> dict:
    """Keep measurement units and explicitly omit unknown conditions."""

    def text(key: str) -> str | None:
        item = cell.get(key)
        return (
            item.strip()[:256]
            if isinstance(item, str) and item.strip()
            else None
        )

    def rates(key: str) -> list[float]:
        protocol = cell.get(key)
        if not isinstance(protocol, (tuple, list)):
            return []
        return [
            rate
            for stage in protocol[:64]
            if isinstance(stage, dict)
            and (rate := number(stage.get("rate_in_C"))) is not None
        ]

    soc = cell.get("SOC_interval")
    return {
        "cellId": text("cell_id"),
        "formFactor": text("form_factor"),
        "anode": text("anode_material"),
        "cathode": text("cathode_material"),
        "electrolyte": text("electrolyte_material"),
        "nominalAh": number(cell.get("nominal_capacity_in_Ah")),
        "maxVoltageV": number(cell.get("max_voltage_limit_in_V")),
        "minVoltageV": number(cell.get("min_voltage_limit_in_V")),
        "chargeRates": rates("charge_protocol"),
        "dischargeRates": rates("discharge_protocol"),
        "socInterval": [number(v) for v in soc[:2]]
        if isinstance(soc, (list, tuple)) and len(soc) >= 2
        else None,
    }

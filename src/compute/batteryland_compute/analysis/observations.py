"""Record the original first-window shape and charge/discharge settings."""

from collections import Counter

import numpy as np

from batteryland_compute.data.signals import CHANNELS, number

_WINDOW = 100
_CORE = ("voltageV", "currentA", "dischargeAh")
_CONTROLS = (
    "rate_in_C",
    "current_in_A",
    "voltage_in_V",
    "power_in_W",
    "start_soc",
    "end_soc",
    "time_in_s",
)


def _stages(protocol: object) -> list[dict] | None:
    """An empty list means unreported. Null marks malformed records."""
    if protocol is None:
        return []
    if (
        not isinstance(protocol, (list, tuple))
        or len(protocol) > 64
        or not all(isinstance(stage, dict) for stage in protocol)
    ):
        return None
    return [
        {
            key: value
            for key in _CONTROLS
            if (value := number(stage.get(key))) is not None
        }
        for stage in protocol
    ]


class WindowAudit:
    """Inspect raw channel lengths before alignment hides differences."""

    def __init__(self) -> None:
        self.numbers: list[int | None] = []
        self.fields = {name: Counter() for name in CHANNELS}
        self.core_present = 0
        self.core_aligned = 0
        self.timed = 0
        self.gaps = 0
        self.contiguous = 0
        self.examples: dict[str, list] = {
            "gaps": [],
            "missing": [],
            "lengths": [],
        }

    def _example(self, kind: str, record: int) -> None:
        if len(self.examples[kind]) < 3:
            self.examples[kind].append(record)

    def observe(
        self, cycle: dict, index: float | None, arrays: dict[str, np.ndarray]
    ) -> None:
        """Use the first 100 records in acquisition order, including gaps."""
        if len(self.numbers) >= _WINDOW:
            return
        ordinal = len(self.numbers) + 1
        previous = self.numbers[-1] if self.numbers else None
        current = (
            int(index) if index is not None and index.is_integer() else None
        )
        self.numbers.append(current)
        if previous is not None and current is not None:
            self.gaps += max(0, current - previous - 1)
            if current != previous + 1:
                self._example("gaps", ordinal)
        if current is not None and (
            ordinal == 1
            or (
                self.contiguous == ordinal - 1
                and previous is not None
                and current == previous + 1
            )
        ):
            self.contiguous += 1

        lengths = {}
        finite = {}
        for name, key in CHANNELS.items():
            raw = cycle.get(key)
            counts = self.fields[name]
            lengths[name] = len(raw) if isinstance(raw, (list, tuple)) else 0
            finite[name] = int(np.isfinite(arrays[name]).sum())
            if raw is None:
                counts["absent"] += 1
            elif not isinstance(raw, (list, tuple)):
                counts["invalid"] += 1
            elif not raw:
                counts["empty"] += 1
            if finite[name]:
                counts["present"] += 1
                if finite[name] == lengths[name]:
                    counts["complete"] += 1
        for name, length in lengths.items():
            if length != lengths["timeS"]:
                self.fields[name]["unaligned"] += 1
        if not all(finite[key] >= 2 for key in _CORE):
            self._example("missing", ordinal)
            return
        self.core_present += 1
        if len({lengths[key] for key in _CORE}) != 1:
            self._example("lengths", ordinal)
            return
        self.core_aligned += 1
        if lengths["timeS"] == lengths[_CORE[0]] and finite["timeS"] >= 2:
            self.timed += 1

    def export(self, cell: dict) -> dict:
        """Exclude mutable path and lifetime labels from the content index."""
        soc = cell.get("SOC_interval")
        return {
            "charge": _stages(cell.get("charge_protocol")),
            "discharge": _stages(cell.get("discharge_protocol")),
            "socShape": isinstance(soc, (list, tuple)) and len(soc) == 2,
            "window": {
                "inspected": len(self.numbers),
                "first": self.numbers[0] if self.numbers else None,
                "last": self.numbers[-1] if self.numbers else None,
                "invalid": self.numbers.count(None),
                "gaps": self.gaps,
                "contiguous": self.contiguous,
                "present": self.core_present,
                "aligned": self.core_aligned,
                "timed": self.timed,
                "fields": self.fields,
                "examples": self.examples,
            },
        }

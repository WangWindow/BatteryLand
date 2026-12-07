"""Turn legacy cell values into the finite, JSON-safe values the platform stores."""

from __future__ import annotations

import math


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

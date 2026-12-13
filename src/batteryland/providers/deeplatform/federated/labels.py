"""Room-wide life-label normalisation shared by every federated client.

A federated room must optimise one target: every client fits its label scalers
on the provider's public life-label table, never on its own private training
split.  That table (``all_file_life_labels``) is loaded from the same ``Life
labels/*.json`` files in the shared provider workspace by every client, so the
fit is deterministic and produces identical scalers across the room.

The helpers deliberately import neither torch nor the framework.  They run in
the training interpreter, where numpy and scikit-learn are available.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence

import numpy as np
from sklearn.preprocessing import StandardScaler


def life_class(life: float, life_classes: Mapping[str, Sequence[float]]) -> int:
    """Return the provider's life class for one cycle life.

    Classes are the provider's JSON ranges ``[low, high)``.  A life at or above
    every range belongs to the last class, matching the reader's classification
    of the final unbounded bucket.  Non-positive sentinel lives (``-1`` in the
    public table means "not reached") are never classified by the provider
    reader; they fall back to the first class so every table row still has one
    deterministic class.
    """
    number = float(life)
    if not math.isfinite(number):
        raise ValueError("Cycle life must be a finite number")

    ranges: list[tuple[int, float, float]] = []
    for label, bounds in life_classes.items():
        if len(bounds) != 2:
            raise ValueError(f"Life class {label!r} must be a [low, high) pair")
        low, high = float(bounds[0]), float(bounds[1])
        if not math.isfinite(low) or not math.isfinite(high) or low >= high:
            raise ValueError(f"Life class {label!r} has an invalid range")
        ranges.append((int(label), low, high))
    if not ranges:
        raise ValueError("The provider declares no life classes")

    for label, low, high in ranges:
        if low <= number < high:
            return label
    above = max(ranges, key=lambda item: item[2])
    if number >= above[2]:
        return above[0]
    below = min(ranges, key=lambda item: item[1])
    return below[0]


def fit_life_scalers(
    labels: Mapping[str, object],
    life_classes: Mapping[str, Sequence[float]],
) -> tuple[StandardScaler, StandardScaler]:
    """Fit the room's label and life-class scalers on the public label table.

    ``labels`` is the provider's ``file name -> cycle life`` mapping.  Every
    life is used, so all clients see exactly the same table and therefore fit
    exactly the same scalers.  A non-positive value is not a life (``-1`` in the
    public table marks a battery whose end of life was not reached) and is left
    out of both fits.
    """
    if not labels:
        raise ValueError("The provider life-label table is empty")
    lives: list[float] = []
    for file_name, value in labels.items():
        if isinstance(value, bool) or not isinstance(value, (int, float, str)):
            raise ValueError(f"Life label for {file_name!r} is not a number: {value!r}")
        try:
            life = float(value)
        except ValueError:
            raise ValueError(f"Life label for {file_name!r} is not a number: {value!r}") from None
        if not math.isfinite(life):
            raise ValueError(f"Life label for {file_name!r} is not finite: {value!r}")
        if life > 0:
            lives.append(life)
    if not lives:
        raise ValueError("The provider life-label table holds no battery life")
    classes = [life_class(life, life_classes) for life in lives]
    label_scaler = StandardScaler().fit(np.asarray(lives, dtype=float).reshape(-1, 1))
    life_class_scaler = StandardScaler().fit(np.asarray(classes, dtype=float).reshape(-1, 1))
    return label_scaler, life_class_scaler


__all__ = ["fit_life_scalers", "life_class"]

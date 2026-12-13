"""The room-wide life-label scalers are fitted from the public table only."""

from __future__ import annotations

import numpy as np
import pytest

from batteryland.providers.deeplatform.federated.labels import fit_life_scalers, life_class

LIFE_CLASSES = {
    "1": [0, 300],
    "2": [300, 1000],
    "3": [1000, 2000],
    "4": [2000, 100000000],
}


@pytest.mark.parametrize(
    ("life", "expected"),
    [
        (0, 1),
        (299.9, 1),
        (300, 2),
        (999.9, 2),
        (1000, 3),
        (2000, 4),
        (100000000, 4),
        (10**12, 4),
        (-1, 1),
    ],
)
def test_life_class_uses_the_provider_ranges(life: float, expected: int) -> None:
    assert life_class(life, LIFE_CLASSES) == expected


def test_life_class_rejects_non_finite_lives_and_bad_ranges() -> None:
    with pytest.raises(ValueError, match="finite"):
        life_class(float("nan"), LIFE_CLASSES)
    with pytest.raises(ValueError, match="pair"):
        life_class(10, {"1": [0]})
    with pytest.raises(ValueError, match="range"):
        life_class(10, {"1": [300, 0]})
    with pytest.raises(ValueError, match="no life classes"):
        life_class(10, {})


def test_fit_life_scalers_uses_every_public_label_for_both_scalers() -> None:
    labels = {"a.pkl": 100, "b.pkl": 500, "c.pkl": 1500, "d.pkl": 2500}

    label_scaler, life_class_scaler = fit_life_scalers(labels, LIFE_CLASSES)

    np.testing.assert_allclose(label_scaler.mean_, [1150.0])
    np.testing.assert_allclose(
        label_scaler.scale_,
        [np.sqrt(np.mean((np.array([100, 500, 1500, 2500]) - 1150.0) ** 2))],
    )
    np.testing.assert_allclose(life_class_scaler.mean_, [2.5])
    np.testing.assert_allclose(life_class_scaler.scale_, [np.sqrt(1.25)])


def test_fit_life_scalers_is_deterministic_for_the_same_table() -> None:
    labels = {"a.pkl": -1, "b.pkl": 100, "c.pkl": 1500, "d.pkl": 10**12}

    first = fit_life_scalers(labels, LIFE_CLASSES)
    second = fit_life_scalers(labels, LIFE_CLASSES)

    for scaler, repeat in zip(first, second, strict=True):
        np.testing.assert_array_equal(scaler.mean_, repeat.mean_)
        np.testing.assert_array_equal(scaler.scale_, repeat.scale_)


def test_fit_life_scalers_refuses_an_empty_or_non_numeric_table() -> None:
    with pytest.raises(ValueError, match="empty"):
        fit_life_scalers({}, LIFE_CLASSES)
    with pytest.raises(ValueError, match="not a number"):
        fit_life_scalers({"a.pkl": "unknown"}, LIFE_CLASSES)
    with pytest.raises(ValueError, match="not finite"):
        fit_life_scalers({"a.pkl": float("inf")}, LIFE_CLASSES)


def test_fit_ignores_lives_that_were_not_reached() -> None:
    with_sentinels = fit_life_scalers({"a": 100, "b": 300, "c": -1, "d": -5}, LIFE_CLASSES)
    without = fit_life_scalers({"a": 100, "b": 300}, LIFE_CLASSES)
    for fitted, expected in zip(with_sentinels, without, strict=True):
        assert fitted.mean_ == pytest.approx(expected.mean_)
        assert fitted.var_ == pytest.approx(expected.var_)


def test_fit_refuses_a_table_of_sentinels_only() -> None:
    with pytest.raises(ValueError, match="no battery life"):
        fit_life_scalers({"a": -1, "b": -1}, LIFE_CLASSES)

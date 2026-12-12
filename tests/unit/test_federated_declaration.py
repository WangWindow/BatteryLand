"""Federated partition declaration: parsing, normalisation and hashes."""

import pytest

from batteryland.common.errors import DomainError
from batteryland.datasets.federated import declaration

BASE = {"id": "6f1c5c1e-0000-4000-8000-000000000001", "version": 2}
PAYLOAD = {
    "dataset": "demo",
    "clients": [
        {"name": "a", "files": ["a.pkl"]},
        {"name": "b", "files": ["b.pkl"]},
    ],
    "val": ["c.pkl"],
    "test": ["d.pkl"],
}


def test_settings_are_normalised_to_stable_types() -> None:
    settings = declaration.parse_settings(
        {
            "method": "by_dataset_ratio",
            "client_count": 4,
            "ratio": 1,
            "alpha": None,
            "seed": 42,
        }
    )

    assert settings == {
        "method": "by_dataset_ratio",
        "client_count": 4,
        "ratio": 1.0,
        "alpha": None,
        "seed": 42,
    }
    assert type(settings["ratio"]) is float

    dirichlet = declaration.parse_settings(
        {"method": "dirichlet", "client_count": 3, "alpha": 1, "seed": 0}
    )
    assert dirichlet["alpha"] == 1.0
    assert dirichlet["ratio"] is None


def test_seed_is_required_and_never_defaulted() -> None:
    with pytest.raises(DomainError) as error:
        declaration.parse_settings({"method": "random", "client_count": 2})

    assert error.value.symbol == "invalid_input"

    for seed in (-1, 2**32, True, 1.5, "1"):
        with pytest.raises(DomainError):
            declaration.parse_settings({"method": "random", "client_count": 2, "seed": seed})


@pytest.mark.parametrize(
    "settings",
    [
        {"method": "random", "client_count": 2, "ratio": 0.5, "seed": 1},
        {"method": "by_dataset", "ratio": 0.5, "seed": 1},
        {"method": "by_dataset", "alpha": 0.5, "seed": 1},
        {"method": "by_dataset_ratio", "seed": 1},
        {"method": "by_dataset_ratio", "ratio": 0.5, "alpha": 1, "seed": 1},
        {"method": "dirichlet", "client_count": 2, "seed": 1},
        {"method": "dirichlet", "client_count": 2, "alpha": 0, "seed": 1},
        {"method": "dirichlet", "client_count": 2, "alpha": 1, "ratio": 0.5, "seed": 1},
        {"method": "unknown", "client_count": 2, "seed": 1},
        {"method": "random", "client_count": 2, "seed": 1, "extra": 1},
    ],
)
def test_method_parameters_and_unknown_fields_are_rejected(settings: dict) -> None:
    with pytest.raises(DomainError) as error:
        declaration.parse_settings(settings)

    assert error.value.symbol == "invalid_input"


def test_settings_hash_is_stable_when_by_dataset_omits_client_count() -> None:
    first = declaration.parse_settings({"method": "by_dataset", "seed": 7})
    second = declaration.parse_settings({"method": "by_dataset", "client_count": None, "seed": 7})

    assert first == second
    assert declaration.settings_sha256(first) == declaration.settings_sha256(second)
    assert declaration.content_hash(BASE, first, PAYLOAD) == declaration.content_hash(
        BASE, second, PAYLOAD
    )


def test_content_hash_tracks_base_settings_and_payload() -> None:
    settings = declaration.parse_settings({"method": "random", "client_count": 2, "seed": 7})
    digest = declaration.content_hash(BASE, settings, PAYLOAD)

    assert len(digest) == 64
    assert digest == declaration.content_hash({"version": 2, "id": BASE["id"]}, settings, PAYLOAD)
    assert digest != declaration.content_hash(BASE | {"version": 3}, settings, PAYLOAD)
    assert digest != declaration.content_hash(BASE, settings | {"seed": 8}, PAYLOAD)
    assert digest != declaration.content_hash(
        BASE,
        settings,
        PAYLOAD | {"val": ["e.pkl"]},
    )


def test_receipt_ref_carries_the_third_split_ref_shape() -> None:
    settings = declaration.parse_settings({"method": "random", "client_count": 2, "seed": 7})

    ref = declaration.receipt_ref(BASE, settings, PAYLOAD)

    assert ref == {
        "federated": {
            "base_split": {"id": BASE["id"], "version": 2},
            "settings_sha256": declaration.settings_sha256(settings),
            "content_hash": declaration.content_hash(BASE, settings, PAYLOAD),
        }
    }
    assert len(ref["federated"]["settings_sha256"]) == 64
    assert len(ref["federated"]["content_hash"]) == 64

import pytest

from batteryland.common.errors import DomainError
from batteryland.datasets.federated.validation import content_hash, validate_payload

KNOWN = {"a.pkl", "b.pkl", "c.pkl", "d.pkl"}


def payload() -> dict:
    return {
        "dataset": "demo",
        "clients": [
            {"name": "client-1", "files": ["a.pkl"]},
            {"name": "client-2", "files": ["b.pkl"]},
        ],
        "val": ["c.pkl"],
        "test": ["d.pkl"],
    }


def test_valid_payload_is_accepted() -> None:
    validate_payload(payload(), KNOWN)


def test_payload_needs_at_least_two_clients() -> None:
    value = payload()
    value["clients"] = value["clients"][:1]
    with pytest.raises(DomainError, match="at least two clients"):
        validate_payload(value, KNOWN)


def test_client_names_must_be_unique() -> None:
    value = payload()
    value["clients"][1]["name"] = "client-1"
    with pytest.raises(DomainError, match="Client names must be unique"):
        validate_payload(value, KNOWN)


def test_every_member_must_be_a_known_file() -> None:
    value = payload()
    value["clients"][1]["files"] = ["unknown.pkl"]
    with pytest.raises(DomainError, match="not a known battery file"):
        validate_payload(value, KNOWN)


def test_a_file_belongs_to_exactly_one_client() -> None:
    value = payload()
    value["clients"][1]["files"] = ["a.pkl"]
    with pytest.raises(DomainError, match="exactly one client"):
        validate_payload(value, KNOWN)


def test_client_members_must_not_repeat_in_val_or_test() -> None:
    value = payload()
    value["val"] = ["b.pkl"]
    with pytest.raises(DomainError, match="cannot also be in val or test"):
        validate_payload(value, KNOWN)


def test_every_client_needs_a_member() -> None:
    value = payload()
    value["clients"][1]["files"] = []
    with pytest.raises(DomainError, match="at least one member"):
        validate_payload(value, KNOWN)


def test_unknown_val_or_test_file_is_rejected() -> None:
    value = payload()
    value["test"] = ["missing.pkl"]
    with pytest.raises(DomainError, match="val or test member is not a known"):
        validate_payload(value, KNOWN)


def test_content_hash_ignores_key_order_but_tracks_members() -> None:
    first = payload()
    second = {
        "test": ["d.pkl"],
        "val": ["c.pkl"],
        "clients": [
            {"files": ["a.pkl"], "name": "client-1"},
            {"files": ["b.pkl"], "name": "client-2"},
        ],
        "dataset": "demo",
    }
    assert content_hash(first) == content_hash(second)
    assert content_hash(first) != content_hash(
        first | {"clients": [{"name": "client-1", "files": ["a.pkl"]}]}
    )

"""A base split referenced by a stored federated partition cannot be deleted."""

from tests.app_support import api_client
from tests.support import register_split


def test_split_deletion_is_refused_while_a_federated_row_references_it(settings) -> None:
    split = register_split(
        settings,
        "base",
        ("a.pkl", "b.pkl", "c.pkl", "d.pkl"),
        {"train": ("a.pkl", "b.pkl"), "val": ("c.pkl",), "test": ("d.pkl",)},
        root_alias="demo",
    )["split"]
    with api_client(settings, start_monitor=False) as client:
        created = client.post(
            "/api/v1/federated-splits",
            json={
                "name": "referencing partition",
                "base_split_id": split["id"],
                "base_split_version": split["version"],
                "method": "random",
                "client_count": 2,
                "seed": 7,
            },
        )
        assert created.status_code == 201, created.text
        identity = created.json()["data"]["id"]

        refused = client.delete(f"/api/v1/splits/{split['id']}")
        assert refused.status_code == 409, refused.text
        assert refused.json()["data"]["error"] == "resource_in_use"

        assert client.delete(f"/api/v1/federated-splits/{identity}").status_code == 200
        assert client.delete(f"/api/v1/splits/{split['id']}").status_code == 200

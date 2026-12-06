import json

from fastapi.testclient import TestClient


def import_source(
    client: TestClient,
    alias: str,
    names: list[str],
    labels: dict[str, float] | None = None,
) -> tuple[str, dict[str, str]]:
    root = client.app.state.settings.source_roots[alias]
    for name in names:
        (root / name).write_bytes(name.encode())
    if labels is not None:
        label_root = root / "metadata" / "Life labels"
        label_root.mkdir(parents=True)
        (label_root / "demo_labels.json").write_text(json.dumps(labels), encoding="utf-8")
        (root / "batteryland.datasets.json").write_text(
            json.dumps(
                {
                    "schema": 1,
                    "name": f"{alias} root",
                    "labels": "metadata/Life labels",
                }
            ),
            encoding="utf-8",
        )
    resources = client.app.state.container.resources
    source = resources.create_source(alias, alias)
    resources.import_batteries(source["id"], [{"file_name": name} for name in names])
    items = client.get("/api/v1/batteries", params={"page_size": 200}).json()["data"]["items"]
    return source["id"], {
        item["file_name"]: item["id"] for item in items if item["source_id"] == source["id"]
    }


def selection(client: TestClient, source_id: str, battery_ids: list[str]) -> dict[str, object]:
    sources = client.get("/api/v1/data-sources", params={"page_size": 200}).json()["data"]["items"]
    source = next(item for item in sources if item["id"] == source_id)
    return {
        "source_id": source_id,
        "expected_revision": source["revision"],
        "battery_ids": battery_ids,
    }


def create_base_split(
    client: TestClient,
    selections: list[dict[str, object]],
    partitions: dict[str, list[str]],
) -> dict:
    response = client.post(
        "/api/v1/splits",
        json={
            "name": "base-split",
            "source_selections": selections,
            "method": "manual",
            "partitions": partitions,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["data"]


def single_source_base(client: TestClient) -> tuple[dict[str, str], dict]:
    source, ids = import_source(
        client,
        "demo",
        [f"{name}.pkl" for name in "abcdefgh"],
        labels={f"{name}.pkl": float(index * 10) for index, name in enumerate("abcdef", 1)},
    )
    base = create_base_split(
        client,
        [selection(client, source, list(ids.values()))],
        {
            "train": [ids[f"{name}.pkl"] for name in "abcdef"],
            "val": [ids["g.pkl"]],
            "test": [ids["h.pkl"]],
        },
    )
    return ids, base


def test_federated_split_create_preview_members_and_identical_content(client: TestClient) -> None:
    _, base = single_source_base(client)
    body = {
        "name": "federated random",
        "base_split_id": base["id"],
        "base_split_version": base["version"],
        "method": "random",
        "client_count": 3,
        "seed": 42,
    }

    preview = client.post("/api/v1/federated-splits/preview", json=body)
    assert preview.status_code == 200, preview.text
    preview_data = preview.json()["data"]
    assert preview_data["dataset"] == "base-split"
    assert preview_data["method"] == "random"
    assert preview_data["seed"] == 42
    assert preview_data["client_count"] == 3
    assert preview_data["val_count"] == 1
    assert preview_data["test_count"] == 1
    assert [item["member_count"] for item in preview_data["clients"]] == [2, 2, 2]
    assert [item["labelled_count"] for item in preview_data["clients"]] == [2, 2, 2]
    overall_min = min(item["labels"]["minimum"] for item in preview_data["clients"])
    overall_max = max(item["labels"]["maximum"] for item in preview_data["clients"])
    assert (overall_min, overall_max) == (10.0, 60.0)
    for item in preview_data["clients"]:
        assert item["labels"]["minimum"] <= item["labels"]["median"]
        assert item["labels"]["median"] <= item["labels"]["maximum"]

    created = client.post("/api/v1/federated-splits", json=body)
    assert created.status_code == 201, created.text
    split = created.json()["data"]
    assert split["name"] == "federated random"
    assert split["dataset"] == "base-split"
    assert split["base_split_id"] == base["id"]
    assert split["base_split_version"] == base["version"]
    assert split["method"] == "random"
    assert split["seed"] == 42
    assert split["client_count"] == 3
    assert split["ratio"] is None
    assert split["alpha"] is None
    assert split["revision"] == 1
    assert split["counts"] == {"clients": 3, "members": 6, "val": 1, "test": 1}
    assert len(split["content_hash"]) == 64
    assert split["payload"]["dataset"] == "base-split"
    assert len(split["payload"]["clients"]) == 3
    assert split["payload"]["val"] == ["g.pkl"]
    assert split["payload"]["test"] == ["h.pkl"]

    listing = client.get("/api/v1/federated-splits", params={"q": "random"})
    assert listing.status_code == 200
    assert listing.json()["data"]["total"] == 1
    assert listing.json()["data"]["items"][0]["payload"] is None

    detail = client.get(f"/api/v1/federated-splits/{split['id']}")
    assert detail.status_code == 200
    assert detail.json()["data"]["payload"] == split["payload"]

    selected = split["payload"]["clients"][0]
    members = client.get(
        f"/api/v1/federated-splits/{split['id']}/members",
        params={"client": selected["name"], "page": 1, "page_size": 1},
    )
    assert members.status_code == 200, members.text
    assert members.json()["data"]["total"] == len(selected["files"])
    assert len(members.json()["data"]["items"]) == 1
    assert members.json()["data"]["items"][0]["file_name"] in selected["files"]
    second_page = client.get(
        f"/api/v1/federated-splits/{split['id']}/members",
        params={"client": selected["name"], "page": 2, "page_size": 1},
    )
    assert second_page.json()["data"]["items"][0]["file_name"] in selected["files"]

    repeated = client.post(
        "/api/v1/federated-splits",
        json=body | {"name": "a different display name"},
    )
    assert repeated.status_code == 201
    assert repeated.json()["data"]["id"] == split["id"]
    assert repeated.json()["data"]["name"] == "federated random"
    assert client.get("/api/v1/federated-splits").json()["data"]["total"] == 1

    deleted = client.delete(f"/api/v1/federated-splits/{split['id']}")
    assert deleted.status_code == 200
    assert deleted.json()["data"] == {"deleted": True}
    assert client.get(f"/api/v1/federated-splits/{split['id']}").status_code == 404


def test_federated_split_preview_needs_no_name(client: TestClient) -> None:
    _, base = single_source_base(client)
    parameters = {
        "base_split_id": base["id"],
        "base_split_version": base["version"],
        "method": "dirichlet",
        "client_count": 2,
        "alpha": 0.5,
        "seed": 7,
    }

    unnamed = client.post("/api/v1/federated-splits/preview", json=parameters)
    assert unnamed.status_code == 200, unnamed.text
    named = client.post(
        "/api/v1/federated-splits/preview", json=parameters | {"name": "named later"}
    )
    assert named.status_code == 200, named.text
    assert unnamed.json()["data"] == named.json()["data"]
    assert unnamed.json()["data"]["client_count"] == 2

    # Creating is a different matter: the stored split must have a display name.
    assert client.post("/api/v1/federated-splits", json=parameters).status_code == 422


def test_federated_split_records_a_generated_seed_when_omitted(client: TestClient) -> None:
    _, base = single_source_base(client)
    body = {
        "name": "auto seed",
        "base_split_id": base["id"],
        "base_split_version": base["version"],
        "method": "random",
        "client_count": 2,
    }

    preview = client.post("/api/v1/federated-splits/preview", json=body)
    assert preview.status_code == 200
    assert isinstance(preview.json()["data"]["seed"], int)

    created = client.post("/api/v1/federated-splits", json=body)
    assert created.status_code == 201, created.text
    seed = created.json()["data"]["seed"]
    assert type(seed) is int and 0 <= seed < 2**32


def test_federated_split_by_dataset_uses_source_names_and_shared_holdout(
    client: TestClient,
) -> None:
    demo, demo_ids = import_source(
        client,
        "demo",
        ["a.pkl", "b.pkl", "c.pkl", "d.pkl"],
        labels={"a.pkl": 10.0, "b.pkl": 20.0},
    )
    other, other_ids = import_source(client, "other", ["x.pkl", "y.pkl"])
    base = create_base_split(
        client,
        [
            selection(client, demo, list(demo_ids.values())),
            selection(client, other, list(other_ids.values())),
        ],
        {
            "train": [demo_ids["a.pkl"], demo_ids["b.pkl"], other_ids["x.pkl"], other_ids["y.pkl"]],
            "val": [demo_ids["c.pkl"]],
            "test": [demo_ids["d.pkl"]],
        },
    )
    body = {
        "name": "by source",
        "base_split_id": base["id"],
        "base_split_version": base["version"],
        "method": "by_dataset",
    }

    preview = client.post("/api/v1/federated-splits/preview", json=body)
    assert preview.status_code == 200, preview.text
    preview_data = preview.json()["data"]
    assert [item["name"] for item in preview_data["clients"]] == ["demo", "other"]
    assert [item["member_count"] for item in preview_data["clients"]] == [2, 2]
    assert [item["labelled_count"] for item in preview_data["clients"]] == [2, 0]
    assert preview_data["clients"][1]["labels"] == {
        "minimum": None,
        "median": None,
        "maximum": None,
    }

    created = client.post("/api/v1/federated-splits", json=body)
    assert created.status_code == 201, created.text
    split = created.json()["data"]
    assert split["client_count"] == 2
    assert split["ratio"] is None
    assert split["alpha"] is None
    assert [client["name"] for client in split["payload"]["clients"]] == ["demo", "other"]
    assert sorted(split["payload"]["clients"][0]["files"]) == ["a.pkl", "b.pkl"]
    assert sorted(split["payload"]["clients"][1]["files"]) == ["x.pkl", "y.pkl"]


def test_federated_split_rejects_bad_parameters_and_unknown_bases(client: TestClient) -> None:
    _, base = single_source_base(client)
    common = {
        "name": "bad",
        "base_split_id": base["id"],
        "base_split_version": base["version"],
        "method": "random",
    }

    assert client.post("/api/v1/federated-splits", json=common).status_code == 422
    assert (
        client.post("/api/v1/federated-splits", json=common | {"client_count": 99}).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits",
            json=common | {"method": "dirichlet", "client_count": 2},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits",
            json=common | {"method": "dirichlet", "client_count": 2, "alpha": 0},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits",
            json=common | {"method": "dirichlet", "client_count": 2, "alpha": 0.5, "ratio": 0.5},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits",
            json=common | {"method": "by_dataset_ratio", "ratio": 0.5},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits", json=common | {"client_count": 2, "seed": -1}
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits",
            json=common
            | {
                "base_split_id": "00000000-0000-0000-0000-000000000000",
                "client_count": 2,
            },
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/v1/federated-splits",
            json=common | {"base_split_version": 2, "client_count": 2},
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/v1/federated-splits",
            json=common | {"method": "unsupported", "client_count": 2},
        ).status_code
        == 422
    )

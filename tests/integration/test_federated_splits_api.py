import json
from uuid import uuid4

from fastapi.testclient import TestClient

from batteryland.datasets.federated import declaration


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


def store_federated_split(client: TestClient, base: dict, body: dict) -> dict:
    """Store the partition the computed experiment flow would bind to."""
    container = client.app.state.container
    resolved = container.splits.get(base["id"], base["version"])
    settings = declaration.parse_settings(
        {
            "method": body["method"],
            "client_count": body.get("client_count"),
            "ratio": body.get("ratio"),
            "alpha": body.get("alpha"),
            "seed": body["seed"],
        }
    )
    prepared = container.federated_splits.prepare(resolved, settings)
    with container.database.unit_of_work() as unit:
        record, _ = unit.federated_splits.find_or_add(
            str(uuid4()),
            name="auto:" + prepared["content_hash"][:16],
            dataset=prepared["dataset"],
            base_split_id=prepared["base_split_id"],
            base_split_version=prepared["base_split_version"],
            content_hash=prepared["content_hash"],
            payload=prepared["payload"],
            method=prepared["method"],
            seed=prepared["seed"],
            client_count=prepared["client_count"],
            ratio=prepared["ratio"],
            alpha=prepared["alpha"],
        )
    return record


def test_federated_split_preview_get_and_members(client: TestClient) -> None:
    _, base = single_source_base(client)
    parameters = {
        "base_split_id": base["id"],
        "base_split_version": base["version"],
        "method": "random",
        "client_count": 3,
        "seed": 42,
    }

    preview = client.post("/api/v1/federated-splits/preview", json=parameters)
    assert preview.status_code == 200, preview.text
    preview_data = preview.json()["data"]
    assert preview_data["dataset"] == "base-split"
    assert preview_data["base_split_id"] == base["id"]
    assert preview_data["base_split_version"] == base["version"]
    assert preview_data["method"] == "random"
    assert preview_data["seed"] == 42
    assert preview_data["client_count"] == 3
    assert preview_data["val_count"] == 1
    assert preview_data["test_count"] == 1
    assert len(preview_data["content_hash"]) == 64
    assert len(preview_data["settings_sha256"]) == 64
    assert [item["member_count"] for item in preview_data["clients"]] == [2, 2, 2]
    assert [item["labelled_count"] for item in preview_data["clients"]] == [2, 2, 2]
    overall_min = min(item["labels"]["minimum"] for item in preview_data["clients"])
    overall_max = max(item["labels"]["maximum"] for item in preview_data["clients"])
    assert (overall_min, overall_max) == (10.0, 60.0)
    for item in preview_data["clients"]:
        assert item["labels"]["minimum"] <= item["labels"]["median"]
        assert item["labels"]["median"] <= item["labels"]["maximum"]

    split = store_federated_split(client, base, parameters)

    detail = client.get(f"/api/v1/federated-splits/{split['id']}")
    assert detail.status_code == 200
    assert detail.json()["data"]["payload"] == split["payload"]
    assert detail.json()["data"]["name"] == "auto:" + split["content_hash"][:16]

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


def test_federated_split_lookups_report_missing_rows_and_clients(client: TestClient) -> None:
    _, base = single_source_base(client)
    split = store_federated_split(
        client,
        base,
        {
            "base_split_id": base["id"],
            "base_split_version": base["version"],
            "method": "random",
            "client_count": 2,
            "seed": 7,
        },
    )
    missing = "00000000-0000-4000-8000-000000000000"
    assert client.get(f"/api/v1/federated-splits/{missing}").status_code == 404
    unknown_client = client.get(
        f"/api/v1/federated-splits/{split['id']}/members",
        params={"client": "nobody"},
    )
    assert unknown_client.status_code == 404
    assert unknown_client.json()["data"]["error"] == "not_found"


def test_federated_split_preview_requires_a_seed_and_rejects_a_name(
    client: TestClient,
) -> None:
    _, base = single_source_base(client)
    parameters = {
        "base_split_id": base["id"],
        "base_split_version": base["version"],
        "method": "dirichlet",
        "client_count": 2,
        "alpha": 0.5,
    }

    assert client.post("/api/v1/federated-splits/preview", json=parameters).status_code == 422
    unnamed = client.post("/api/v1/federated-splits/preview", json=parameters | {"seed": 7})
    assert unnamed.status_code == 200, unnamed.text
    assert unnamed.json()["data"]["seed"] == 7
    assert unnamed.json()["data"]["client_count"] == 2
    named = client.post(
        "/api/v1/federated-splits/preview",
        json=parameters | {"seed": 7, "name": "named later"},
    )
    assert named.status_code == 422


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

    preview = client.post(
        "/api/v1/federated-splits/preview",
        json={
            "base_split_id": base["id"],
            "base_split_version": base["version"],
            "method": "by_dataset",
            "seed": 7,
        },
    )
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
    split = store_federated_split(
        client,
        base,
        {
            "base_split_id": base["id"],
            "base_split_version": base["version"],
            "method": "by_dataset",
            "seed": 7,
        },
    )
    assert split["client_count"] == 2
    assert split["ratio"] is None
    assert split["alpha"] is None
    assert [client["name"] for client in split["payload"]["clients"]] == ["demo", "other"]
    assert sorted(split["payload"]["clients"][0]["files"]) == ["a.pkl", "b.pkl"]
    assert sorted(split["payload"]["clients"][1]["files"]) == ["x.pkl", "y.pkl"]


def test_federated_split_preview_rejects_bad_parameters_and_unknown_bases(
    client: TestClient,
) -> None:
    _, base = single_source_base(client)
    common = {
        "base_split_id": base["id"],
        "base_split_version": base["version"],
        "method": "random",
    }

    assert (
        client.post("/api/v1/federated-splits/preview", json=common | {"seed": 7}).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits/preview", json=common | {"client_count": 99, "seed": 7}
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits/preview",
            json=common | {"method": "dirichlet", "client_count": 2, "seed": 7},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits/preview",
            json=common | {"method": "dirichlet", "client_count": 2, "alpha": 0, "seed": 7},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits/preview",
            json=common
            | {"method": "dirichlet", "client_count": 2, "alpha": 0.5, "ratio": 0.5, "seed": 7},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits/preview",
            json=common | {"method": "by_dataset_ratio", "seed": 7},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits/preview",
            json=common | {"client_count": 2, "seed": -1},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits/preview",
            json=common | {"client_count": 2, "seed": 2**32},
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/api/v1/federated-splits/preview",
            json=common
            | {
                "base_split_id": "00000000-0000-0000-0000-000000000000",
                "client_count": 2,
                "seed": 7,
            },
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/v1/federated-splits/preview",
            json=common | {"base_split_version": 2, "client_count": 2, "seed": 7},
        ).status_code
        == 404
    )
    assert (
        client.post(
            "/api/v1/federated-splits/preview",
            json=common | {"method": "unsupported", "client_count": 2, "seed": 7},
        ).status_code
        == 422
    )


from fastapi.testclient import TestClient


def _indexed_source(client: TestClient, settings) -> tuple[str, int, list[dict]]:
    folder = settings.source_roots["demo"]
    folder.mkdir(exist_ok=True)
    for name in ("cell-a.pkl", "cell-b.pkl"):
        (folder / name).write_bytes(name.encode())
    client.app.state.container.catalog_indexer.index()
    sources = client.get("/api/v1/data-sources?page_size=20").json()["data"]["items"]
    source = next(item for item in sources if item["name"] == "demo")
    batteries = client.get(
        f"/api/v1/batteries?source_ids={source['id']}&page_size=20"
    ).json()["data"]["items"]
    return source["id"], source["revision"], batteries


def test_selection_preview_is_reusable_without_a_logical_dataset(client, settings) -> None:
    source_id, revision, batteries = _indexed_source(client, settings)
    response = client.post(
        "/api/v1/selections/preview",
        json={
            "source_selections": [
                {
                    "source_id": source_id,
                    "expected_revision": revision,
                    "battery_ids": [item["id"] for item in batteries],
                }
            ]
        },
    )
    assert response.status_code == 200, response.text
    payload = response.json()["data"]
    assert payload["total"] == 2
    assert {item["id"] for item in payload["items"]} == {item["id"] for item in batteries}


def test_split_keeps_its_selection_reference_and_source_dataset_count(client, settings) -> None:
    source_id, revision, batteries = _indexed_source(client, settings)
    logical = client.post(
        "/api/v1/logical-datasets",
        json={
            "name": "demo subset",
            "source_selections": [
                {
                    "source_id": source_id,
                    "expected_revision": revision,
                    "battery_ids": [item["id"] for item in batteries],
                }
            ],
        },
    )
    assert logical.status_code == 201, logical.text
    logical_id = logical.json()["data"]["id"]

    created = client.post(
        "/api/v1/splits",
        json={
            "name": "demo 50/50",
            "logical_dataset_id": logical_id,
            "method": "random",
            "ratios": {"train": 0.5, "val": 0.5, "test": 0.0},
            "seed": 7,
        },
    )
    assert created.status_code == 201, created.text
    split = created.json()["data"]
    assert split["logical_dataset_id"] == logical_id

    listed = client.get(
        f"/api/v1/splits?logical_dataset_id={logical_id}&page_size=20"
    ).json()["data"]
    assert listed["total"] == 1
    assert listed["items"][0]["logical_dataset_id"] == logical_id

    sources = client.get("/api/v1/data-sources?page_size=20").json()["data"]["items"]
    source = next(item for item in sources if item["id"] == source_id)
    assert source["dataset_count"] == 1

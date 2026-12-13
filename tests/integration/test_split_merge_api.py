from uuid import uuid4

from fastapi.testclient import TestClient

from tests.app_support import selection, setup_batteries


def add_battery(
    client: TestClient, source_id: str, file_name: str, root_alias: str = "demo"
) -> str:
    root = client.app.state.settings.source_roots[root_alias]
    (root / file_name).write_bytes(file_name.encode())
    resources = client.app.state.container.resources
    resources.import_batteries(source_id, [{"file_name": file_name}])
    items = client.get("/api/v1/batteries", params={"q": file_name}).json()["data"]["items"]
    return next(item["id"] for item in items if item["file_name"] == file_name)


def create_split(
    client: TestClient, name: str, source_id: str, partitions: dict[str, list[str]]
) -> dict:
    members = [member for group in partitions.values() for member in group]
    response = client.post(
        "/api/v1/splits",
        json={
            "name": name,
            "source_selections": selection(client, source_id, members),
            "method": "manual",
            "partitions": partitions,
        },
    )
    assert response.status_code == 201, response.text
    return response.json()["data"]


def overlapping_splits(client: TestClient) -> tuple[dict, dict, dict[str, str]]:
    source, ids = setup_batteries(client)
    fifth = add_battery(client, source, "e.pkl")
    names = {"a": ids[0], "b": ids[1], "c": ids[2], "d": ids[3], "e": fifth}
    first = create_split(
        client,
        "first",
        source,
        {"train": [ids[0], ids[1]], "val": [ids[2]], "test": [ids[3]]},
    )
    second = create_split(
        client,
        "second",
        source,
        {"train": [ids[0], ids[2]], "val": [fifth], "test": [ids[1]]},
    )
    return first, second, names


def test_merge_preview_reports_counts_conflicts_and_readiness_without_writing(
    client: TestClient,
) -> None:
    first, second, ids = overlapping_splits(client)
    before = client.get("/api/v1/splits").json()["data"]["total"]

    response = client.post(
        "/api/v1/splits/merge/preview",
        json={"sources": [{"id": first["id"]}, {"id": second["id"], "version": 1}]},
    )

    assert response.status_code == 200, response.text
    preview = response.json()["data"]
    assert preview["sources"] == [
        {
            "id": first["id"],
            "version": 1,
            "name": "first",
            "counts": {"train": 2, "val": 1, "test": 1},
        },
        {
            "id": second["id"],
            "version": 1,
            "name": "second",
            "counts": {"train": 2, "val": 1, "test": 1},
        },
    ]
    assert preview["counts"] == {"all": 5, "train": 3, "val": 1, "test": 1}
    assert preview["execution_ready"] is True
    assert preview["resolution"]["issues"] == []
    conflicts = {conflict["battery_id"]: conflict for conflict in preview["conflicts"]}
    assert set(conflicts) == {ids["b"], ids["c"]}
    assert conflicts[ids["b"]]["file_name"] == "b.pkl"
    assert conflicts[ids["b"]]["source_name"] == "demo"
    assert conflicts[ids["b"]]["partitions"] == ["train", "test"]
    assert conflicts[ids["b"]]["sources"] == [
        {"id": first["id"], "version": 1, "name": "first", "partition": "train"},
        {"id": second["id"], "version": 1, "name": "second", "partition": "test"},
    ]
    assert conflicts[ids["c"]]["partitions"] == ["train", "val"]
    assert conflicts[ids["c"]]["sources"] == [
        {"id": first["id"], "version": 1, "name": "first", "partition": "val"},
        {"id": second["id"], "version": 1, "name": "second", "partition": "train"},
    ]
    assert client.get("/api/v1/splits").json()["data"]["total"] == before


def test_merge_creates_an_editable_dataset_with_provenance_and_conflicts_in_train(
    client: TestClient,
) -> None:
    first, second, ids = overlapping_splits(client)
    preview = client.post(
        "/api/v1/splits/merge/preview",
        json={"sources": [{"id": first["id"]}, {"id": second["id"]}]},
    ).json()["data"]

    response = client.post(
        "/api/v1/splits/merge",
        json={"name": "merged", "sources": [{"id": first["id"]}, {"id": second["id"]}]},
    )

    assert response.status_code == 201, response.text
    created = response.json()["data"]
    assert created["version"] == created["head_version"] == 1
    assert created["origin"] == "created"
    assert created["read_only"] is False
    assert created["counts"] == {
        "train": preview["counts"]["train"],
        "val": preview["counts"]["val"],
        "test": preview["counts"]["test"],
    }
    assert created["merged_from"] == [
        {"id": first["id"], "version": 1, "name": "first"},
        {"id": second["id"], "version": 1, "name": "second"},
    ]
    assert created["payload"]["train"] == [ids["a"], ids["b"], ids["c"]]
    assert created["payload"]["val"] == [ids["e"]]
    assert created["payload"]["test"] == [ids["d"]]

    members = client.get(f"/api/v1/splits/{created['id']}/members").json()["data"]["items"]
    expected_names = {
        "train": {"a.pkl", "b.pkl", "c.pkl"},
        "val": {"e.pkl"},
        "test": {"d.pkl"},
    }
    assert [
        [item["file_name"] for item in members if item["file_name"] in files]
        for files in expected_names.values()
    ] == [["a.pkl", "b.pkl", "c.pkl"], ["e.pkl"], ["d.pkl"]]

    logs = client.get("/api/v1/operation-logs", params={"category": "dataset"}).json()["data"][
        "items"
    ]
    merged_log = next(item for item in logs if item["target_id"] == created["id"])
    assert merged_log["action"] == "合并数据集"
    assert merged_log["detail"]["merged_from"] == created["merged_from"]

    edited = client.put(
        f"/api/v1/splits/{created['id']}",
        json={
            "name": "merged renamed",
            "source_selections": selection(
                client,
                created["payload"]["sources"][0]["source_id"],
                [ids["a"], ids["b"], ids["c"], ids["d"], ids["e"]],
            ),
            "method": "manual",
            "expected_revision": 1,
            "partitions": {
                "train": [ids["a"], ids["b"], ids["c"]],
                "val": [ids["e"]],
                "test": [ids["d"]],
            },
        },
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["data"]["head_version"] == 2
    assert edited.json()["data"]["merged_from"] == created["merged_from"]


def test_merge_reports_duplicate_file_names_through_readiness(client: TestClient) -> None:
    source, ids = setup_batteries(client)
    resources = client.app.state.container.resources
    (client.app.state.settings.source_roots["demo"] / "shared.pkl").write_bytes(b"demo")
    resources.import_batteries(source, [{"file_name": "shared.pkl"}])
    shared = next(
        item["id"]
        for item in client.get("/api/v1/batteries", params={"q": "shared.pkl"}).json()["data"][
            "items"
        ]
        if item["source_id"] == source
    )

    (client.app.state.settings.source_roots["other"] / "shared.pkl").write_bytes(b"other")
    other = resources.create_source("other pool", "other")
    for name in ("shared.pkl", "e.pkl", "f.pkl"):
        (client.app.state.settings.source_roots["other"] / name).write_bytes(name.encode())
    resources.import_batteries(
        other["id"], [{"file_name": name} for name in ("shared.pkl", "e.pkl", "f.pkl")]
    )
    other_ids = {
        item["file_name"]: item["id"]
        for item in client.get("/api/v1/batteries").json()["data"]["items"]
        if item["source_id"] == other["id"]
    }

    first = create_split(
        client, "first", source, {"train": [shared], "val": [ids[0]], "test": [ids[1]]}
    )
    second = create_split(
        client,
        "second",
        other["id"],
        {
            "train": [other_ids["shared.pkl"]],
            "val": [other_ids["e.pkl"]],
            "test": [other_ids["f.pkl"]],
        },
    )

    preview = client.post(
        "/api/v1/splits/merge/preview",
        json={"sources": [{"id": first["id"]}, {"id": second["id"]}]},
    ).json()["data"]
    assert preview["counts"] == {"all": 6, "train": 2, "val": 2, "test": 2}
    assert preview["conflicts"] == []
    assert preview["execution_ready"] is False
    assert preview["resolution"]["duplicates"] == 1
    assert [(issue["file_name"], issue["status"]) for issue in preview["resolution"]["issues"]] == [
        ("shared.pkl", "duplicate_member")
    ]

    response = client.post(
        "/api/v1/splits/merge",
        json={"name": "ambiguous", "sources": [{"id": first["id"]}, {"id": second["id"]}]},
    )
    assert response.status_code == 201, response.text
    created = response.json()["data"]
    assert created["execution_ready"] is False
    assert created["counts"] == {"train": 2, "val": 2, "test": 2}


def test_merge_rejects_missing_duplicate_and_oversized_sources(client: TestClient) -> None:
    first, _, _ = overlapping_splits(client)

    missing = client.post("/api/v1/splits/merge/preview", json={"sources": [{"id": str(uuid4())}]})
    assert missing.status_code == 404
    assert missing.json()["data"]["error"] == "not_found"

    duplicate = client.post(
        "/api/v1/splits/merge/preview",
        json={"sources": [{"id": first["id"]}, {"id": first["id"]}]},
    )
    assert duplicate.status_code == 422
    assert duplicate.json()["data"]["error"] == "invalid_input"

    empty = client.post("/api/v1/splits/merge/preview", json={"sources": []})
    assert empty.status_code == 422

    malformed = client.post("/api/v1/splits/merge/preview", json={"sources": [{"id": "nope"}]})
    assert malformed.status_code == 422

    oversized = client.post(
        "/api/v1/splits/merge/preview",
        json={"sources": [{"id": str(uuid4())} for _ in range(51)]},
    )
    assert oversized.status_code == 422

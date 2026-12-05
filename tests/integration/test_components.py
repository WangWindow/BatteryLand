from fastapi.testclient import TestClient

from batteryland.common.errors import DomainError


def test_real_component_preview_upload_and_checkpoint_round_trip(client: TestClient) -> None:
    catalog = client.get("/api/v1/components")
    assert catalog.status_code == 200
    model = next(
        item
        for item in catalog.json()["data"]
        if item["scope"] == "model" and item["type"] == "cpmlp"
    )
    assert model["id"] and model["source_hash"]
    content = b"from core.register.registryhub import R\n@R.model.register('NewModel')\nclass Model: pass\n"
    uploaded = client.post(
        "/api/v1/components/uploads",
        data={"scope": "model"},
        files={"file": ("model.py", content, "text/x-python")},
    )
    assert uploaded.status_code == 201
    assert uploaded.json()["data"]["activation"] == "next_experiment"
    assert uploaded.json()["data"]["components"][0]["type"] == "newmodel"
    weights = b"\x02\x00\x00\x00\x00\x00\x00\x00{}"
    checkpoint = client.post(
        "/api/v1/checkpoints",
        data={"component_id": model["id"]},
        files={"file": ("weights.safetensors", weights, "application/octet-stream")},
    )
    assert checkpoint.status_code == 201, checkpoint.text
    bundle = checkpoint.json()["data"]
    assert bundle["origin"] == "upload" and bundle["source_experiment_id"] is None
    assert bundle["component"]["id"] == model["id"]
    assert bundle["files"] == [
        {
            "role": "weights",
            "name": "model.safetensors",
            "sha256": bundle["weights_sha256"],
            "size": len(weights),
        }
    ]
    downloaded = client.get(f"/api/v1/checkpoints/{bundle['id']}/files/weights")
    assert downloaded.content == weights
    listing = client.get("/api/v1/checkpoints").json()["data"]
    assert listing["total"] == 1 and listing["items"][0]["id"] == bundle["id"]


def test_unsupported_upload_is_rejected_when_provider_is_unavailable(
    client: TestClient, monkeypatch
) -> None:
    provider = client.app.state.container.provider
    original = provider._control

    def unavailable_catalog(operation, arguments, **kwargs):
        if operation == "catalog":
            raise DomainError("provider_unavailable", "Simulated missing training dependency")
        return original(operation, arguments, **kwargs)

    monkeypatch.setattr(provider, "_control", unavailable_catalog)
    assert client.get("/api/v1/components/model/cpmlp/schema").status_code == 503
    assert client.get("/api/v1/capabilities").status_code == 404
    failure = client.post(
        "/api/v1/components/uploads",
        data={"scope": "model"},
        files={"file": ("../escape.py", b"print('bad')")},
    )
    assert failure.status_code == 422

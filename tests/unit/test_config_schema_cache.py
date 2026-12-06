"""The generated configuration schema is cached per runtime and component changes."""

from copy import deepcopy

from batteryland.providers.deeplatform.gateway import DeeplatformGateway

RUNTIME = {"executable": "/training/python", "prefix": "/training", "python_version": "3.14.7"}
SCHEMA = {
    "$schema": "http://json-schema.org/draft-07/schema#",
    "title": "Deeplatform 实验配置",
    "definitions": {},
}


class ValidationStub:
    def __init__(self) -> None:
        self.requests: list[dict] = []

    def request(self, request, *, provider_commit=None, timeout=None):
        self.requests.append(deepcopy(request))
        return {"ok": True, "data": deepcopy(SCHEMA), "runtime": RUNTIME}


def configured_gateway(settings, monkeypatch):
    gateway = DeeplatformGateway(settings)
    validation = ValidationStub()
    monkeypatch.setattr(gateway, "identity", lambda: "c" * 40)
    monkeypatch.setattr(gateway, "_ensure_runtime", lambda: None)
    monkeypatch.setattr(gateway, "_validation", lambda: validation)
    monkeypatch.setattr(gateway.worker, "identity", lambda: RUNTIME)
    monkeypatch.setattr(gateway, "_restart_validation", lambda: None)
    monkeypatch.setattr(
        gateway,
        "_control",
        lambda operation, arguments, verify=True: {"activation": "next_experiment"},
    )
    (gateway.runtime / "components/uploaded/model").mkdir(parents=True)
    return gateway, validation


def test_schema_is_generated_in_the_runtime_and_reused(settings, monkeypatch):
    gateway, validation = configured_gateway(settings, monkeypatch)

    first = gateway.config_schema()
    second = gateway.config_schema()

    assert first == SCHEMA and second == SCHEMA
    assert [request["operation"] for request in validation.requests] == ["config_schema"]


def test_upload_update_and_delete_drop_the_schema_cache(settings, monkeypatch):
    gateway, validation = configured_gateway(settings, monkeypatch)

    gateway.config_schema()
    gateway.upload("model", "added.py", b"class Added: pass\n")
    gateway.config_schema()
    gateway.update("model", "added", "added.py", b"class Added: pass\n")
    gateway.config_schema()
    gateway.delete_uploaded("components/uploaded/model/added.py")
    gateway.config_schema()

    assert [request["operation"] for request in validation.requests] == ["config_schema"] * 4

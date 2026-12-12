"""Pin the public ONNX export route while its implementation moves to a bundle."""

from __future__ import annotations

import io
import json
import re
import sys
import zipfile
from contextlib import contextmanager
from pathlib import Path
from typing import Any, cast
from uuid import uuid4

import pytest
import yaml

from batteryland.api.app import create_app
from batteryland.api.deps import get_model_exports
from batteryland.bundles.host import (
    ArtifactDownloadsAdapter,
    BundleReadsAdapter,
    ExportHostSettings,
    ExportProviderAdapter,
    HostPorts,
    TrainingRuntimeAdapter,
)
from batteryland.bundles.loader import load_module
from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.experiments.artifacts.export import routes as export_routes
from batteryland.experiments.training.runtime import TrainingRuntime
from batteryland.storage.roots import StorageRoots
from tests.app_support import api_client

ROOT = Path(__file__).resolve().parents[2]
BUNDLE = ROOT / "src/batteryland/bundles/first_party/onnx_export/1.0.0"
_SERVICE = load_module(BUNDLE / "backend/service.py", "batteryland_route_parity_service")


class Experiments:
    def __init__(self, state: str) -> None:
        self.state = state

    def get(self, identity: str) -> dict:
        return {
            "id": identity,
            "name": "Demo Model",
            "state": self.state,
            "created_at": "2026-12-11T00:00:00+00:00",
        }

    def execution(self, identity: str) -> dict:
        raise DomainError("not_found", "实验没有执行回执")


class ValidatedInputs:
    def __init__(self, config: dict, config_text: str | None = None) -> None:
        self.config = config
        self.config_text = (
            json.dumps(config, ensure_ascii=False) if config_text is None else config_text
        )

    def get(self, identity: str) -> dict:
        return {
            "config": self.config,
            "config_text": self.config_text,
            "split_sha256": "split-digest",
        }


class ArtifactRepository:
    def __init__(self, files: list[dict]) -> None:
        self.files = files

    def for_experiment(self, identity: str) -> list[dict]:
        return self.files


class CheckpointRepository:
    def for_experiment(self, identity: str) -> None:
        return None


class Unit:
    def __init__(
        self, state: str, config: dict, files: list[dict], config_text: str | None = None
    ) -> None:
        self.experiments = Experiments(state)
        self.validated_inputs = ValidatedInputs(config, config_text)
        self.artifacts = ArtifactRepository(files)
        self.checkpoints = CheckpointRepository()


class Units:
    def __init__(
        self, state: str, config: dict, files: list[dict], config_text: str | None = None
    ) -> None:
        self.unit = Unit(state, config, files, config_text)

    @contextmanager
    def __call__(self):
        yield self.unit


class Downloads:
    def __init__(self, paths: dict[str, Path]) -> None:
        self.paths = paths

    def download(self, identity: str) -> tuple[Path, str]:
        path = self.paths[identity]
        return path, path.name


class Provider:
    def revision(self) -> str:
        return "rev-1"

    def export_script(self) -> Path:
        return Path("/tmp/export-worker.py")


class Runtime:
    def environment(self, overrides: dict[str, str]) -> dict[str, str]:
        return overrides


CONFIG = {
    "model": {"type": "ExternalLinear", "params": {}},
    "datafactory": {
        "params": {
            "early_cycle_threshold": 2,
            "charge_discharge_len": 8,
        }
    },
}


def build_service(
    tmp_path: Path, *, state: str = "succeeded", config_text: str | None = None
) -> Any:
    weights = tmp_path / "model.safetensors"
    weights.write_bytes(b"weights")
    scaler = tmp_path / "label_scaler"
    scaler.write_bytes(b"scaler")
    files = [
        {
            "id": "weights",
            "kind": "checkpoint",
            "name": "model.safetensors",
            "origin": "provider_process",
            "sha256": "a" * 64,
        },
        {
            "id": "label",
            "name": "label_scaler",
            "origin": "provider_process",
            "sha256": "b" * 64,
        },
    ]
    settings = Settings(data_dir=tmp_path / "var", source_roots={})
    ports = HostPorts(
        settings=ExportHostSettings.from_settings(settings),
        roots=StorageRoots(tmp_path / "var"),
        reads=BundleReadsAdapter(Units(state, CONFIG, files, config_text)),  # type: ignore[arg-type]
        artifacts=ArtifactDownloadsAdapter(Downloads({"weights": weights, "label": scaler})),
        checkpoints=None,
        provider=ExportProviderAdapter(Provider()),
        runtime=TrainingRuntimeAdapter(Runtime()),
    )
    return _SERVICE.ModelExportService(ports)


def test_host_ports_expose_only_the_declared_read_surface(tmp_path: Path) -> None:
    service = build_service(tmp_path)

    assert not hasattr(service, "units")
    assert not hasattr(service.settings, "validation_secret")

    with service.reads() as reads:
        surface = {name for name in dir(reads) if not name.startswith("_")}
        assert surface == {
            "artifact_files",
            "checkpoint_bundle",
            "execution",
            "experiment",
            "validated_input",
        }
        assert not hasattr(reads, "units")
        assert not hasattr(reads, "session")
        assert reads.experiment("experiment-1")["id"] == "experiment-1"

    assert not hasattr(service.artifacts, "units")
    assert not hasattr(service.provider, "settings")


def test_training_runtime_environment_strips_federated_credentials(monkeypatch) -> None:
    names = (
        "BATTERYLAND_FEDERATED_SERVER_URL",
        "BATTERYLAND_FEDERATED_OPERATOR_TOKEN",
        "BATTERYLAND_FEDERATED_JOIN_SECRET",
    )
    for name in names:
        monkeypatch.setenv(name, "must-not-leak")

    runtime = TrainingRuntime(Path(sys.executable))
    runtime._identity = {
        "executable": sys.executable,
        "prefix": str(Path(sys.executable).parent),
        "python_version": "3.14",
    }
    environment = runtime.environment(
        {name: "override-still-stripped" for name in names} | {"PYTHONPATH": "/runtime"}
    )

    assert set(names).isdisjoint(environment)
    assert environment["PYTHONPATH"] == "/runtime"


def fake_worker(monkeypatch, service: Any) -> list[dict]:
    calls: list[dict] = []

    def run(work: Path, request: dict, cwd: Path | None = None) -> None:
        calls.append(request)
        (work / "metadata.json").write_text(
            json.dumps(
                {
                    "files": {},
                    "inputs": {"curve": {"shape": [1, 4]}},
                    "output": {"name": "prediction", "shape": [1, 1]},
                    "export": {},
                }
            ),
            encoding="utf-8",
        )
        (work / "model.onnx").write_bytes(b"onnx-model")

    monkeypatch.setattr(service, "_run_worker", run)
    return calls


def test_envelope_document_is_archived_next_to_the_provider_config(
    settings: Settings, tmp_path: Path, monkeypatch
) -> None:
    """An envelope document exports the provider config that ran plus the original."""
    document = yaml.safe_dump(
        {"batteryland": {"name": "Demo Model", "split": {"id": "split-1", "version": 1}}, **CONFIG},
        allow_unicode=True,
        sort_keys=False,
    )
    service = build_service(tmp_path, config_text=document)
    fake_worker(monkeypatch, service)
    (tmp_path / "legacy").mkdir()
    legacy = build_service(tmp_path / "legacy")
    fake_worker(monkeypatch, legacy)
    experiment_id = str(uuid4())
    with api_client(settings) as client:
        client.app.dependency_overrides[get_model_exports] = lambda: service
        response = client.get(f"/api/v1/experiments/{experiment_id}/export?precision=fp32")
        assert response.status_code == 200, response.text
        client.app.dependency_overrides[get_model_exports] = lambda: legacy
        legacy_response = client.get(f"/api/v1/experiments/{experiment_id}/export?precision=fp32")
        assert legacy_response.status_code == 200, legacy_response.text

    def digest_of(response: Any) -> str:
        return response.headers["content-disposition"].split("-")[-1].rstrip('".zip')

    assert digest_of(response) != digest_of(legacy_response)
    package = "batteryland-export-Demo-Model"
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        names = set(archive.namelist())
        assert f"{package}/source/experiment.yaml" in names
        assert archive.read(f"{package}/source/config.yaml").decode("utf-8") == yaml.safe_dump(
            CONFIG, allow_unicode=True, sort_keys=False
        )
        assert archive.read(f"{package}/source/experiment.yaml").decode("utf-8") == document
    with zipfile.ZipFile(io.BytesIO(legacy_response.content)) as archive:
        assert f"{package}/source/experiment.yaml" not in set(archive.namelist())
        assert archive.read(f"{package}/source/config.yaml").decode("utf-8") == json.dumps(
            CONFIG, ensure_ascii=False
        )


def test_route_serves_the_cached_archive_with_the_legacy_headers(
    settings: Settings, tmp_path: Path, monkeypatch
) -> None:
    service = build_service(tmp_path)
    calls = fake_worker(monkeypatch, service)
    experiment_id = str(uuid4())
    with api_client(settings) as client:
        client.app.dependency_overrides[get_model_exports] = lambda: service

        first = client.get(f"/api/v1/experiments/{experiment_id}/export?precision=fp32")
        assert first.status_code == 200, first.text
        assert first.headers["content-type"] == "application/zip"
        assert first.headers["cache-control"] == "private, no-store"
        name = re.fullmatch(
            r"Demo-Model-fp32-[0-9a-f]{10}\.zip",
            first.headers["content-disposition"].split('filename="', 1)[1].rstrip('"'),
        )
        assert name is not None

        with zipfile.ZipFile(io.BytesIO(first.content)) as archive:
            names = set(archive.namelist())
            prefix = next(item for item in names if item.endswith("/metadata.json"))
            package = prefix.rsplit("/", 1)[0]
            assert package == "batteryland-export-Demo-Model"
            assert f"{package}/model.onnx" in names
            assert f"{package}/source/model.safetensors" in names
            assert f"{package}/source/label_scaler" in names
            assert f"{package}/source/config.yaml" in names

        second = client.get(f"/api/v1/experiments/{experiment_id}/export?precision=fp32")
        assert second.status_code == 200
        assert second.content == first.content
        assert len(calls) == 1
        assert service._leases == {}


class ErrorExports:
    def __init__(self, symbol: str, message: str) -> None:
        self.symbol = symbol
        self.message = message
        self.leased: list[Path] = []
        self.released: list[Path] = []

    def export(self, experiment_id: str, precision: str) -> tuple[Path, str]:
        raise DomainError(self.symbol, self.message)

    def lease(self, path: Path) -> None:
        self.leased.append(path)

    def release(self, path: Path) -> None:
        self.released.append(path)


@pytest.mark.parametrize(
    ("symbol", "message", "status", "code"),
    [
        ("invalid_input", "不支持的导出精度", 422, 1001),
        ("conflict", "只有已完成的实验可以导出模型", 409, 1003),
        ("integration_precondition_failed", "实验缺少可导出的训练配置", 409, 1008),
        ("provider_unavailable", "模型导出失败：worker 启动失败", 503, 1007),
    ],
)
def test_error_matrix_keeps_the_public_envelope(
    settings: Settings, symbol: str, message: str, status: int, code: int
) -> None:
    service = ErrorExports(symbol, message)
    with api_client(settings) as client:
        client.app.dependency_overrides[get_model_exports] = lambda: service
        response = client.get(f"/api/v1/experiments/{uuid4()}/export?precision=fp32")

    assert response.status_code == status
    body = response.json()
    assert body["code"] == code
    assert body["message"] == message
    assert body["data"]["error"] == symbol


def test_a_rejected_export_returns_the_real_chinese_conflict_message(
    settings: Settings, tmp_path: Path
) -> None:
    service = build_service(tmp_path, state="running")
    with api_client(settings) as client:
        client.app.dependency_overrides[get_model_exports] = lambda: service
        response = client.get(f"/api/v1/experiments/{uuid4()}/export?precision=fp32")

    assert response.status_code == 409
    assert response.json()["data"]["error"] == "conflict"
    assert response.json()["message"] == "只有已完成的实验可以导出模型"


def test_invalid_precision_is_still_a_query_validation_error(settings: Settings) -> None:
    with api_client(settings) as client:
        response = client.get(f"/api/v1/experiments/{uuid4()}/export?precision=unknown")

    assert response.status_code == 422


def test_lease_is_released_when_the_response_cannot_be_built(monkeypatch) -> None:
    path = Path("/tmp/export.zip")
    seen: list[tuple[str, Path]] = []

    class LeaseTracker:
        def export(self, experiment_id: str, precision: str) -> tuple[Path, str]:
            return path, "export.zip"

        def lease(self, value: Path) -> None:
            seen.append(("lease", value))

        def release(self, value: Path) -> None:
            seen.append(("release", value))

    class BrokenResponse:
        def __init__(self, *args, **kwargs) -> None:
            raise RuntimeError("response failed")

    monkeypatch.setattr(export_routes, "FileResponse", BrokenResponse)

    with pytest.raises(RuntimeError, match="response failed"):
        export_routes.export_model(uuid4(), cast(Any, LeaseTracker()), "fp32")

    assert seen == [("lease", path), ("release", path)]


def test_openapi_keeps_the_export_route_contract(settings: Settings) -> None:
    schema = create_app(settings).openapi()
    operation = schema["paths"]["/api/v1/experiments/{experiment_id}/export"]["get"]
    parameters = {parameter["name"]: parameter for parameter in operation["parameters"]}
    assert parameters["experiment_id"]["required"] is True
    assert parameters["precision"]["schema"]["enum"] == ["fp32", "fp16", "int8"]
    assert set(operation["responses"]["200"]["content"]) == {"application/zip"}

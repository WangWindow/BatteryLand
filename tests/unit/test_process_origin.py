"""Provider-run artifact origin is neutral and still reads pre-adapter rows."""

import hashlib
from contextlib import contextmanager
from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.config import Settings
from batteryland.db.models import ArtifactRow
from batteryland.experiments.artifacts.export.service import ModelExportService
from batteryland.experiments.artifacts.repository import SqlArtifactRepository
from batteryland.experiments.artifacts.service import ArtifactService
from batteryland.experiments.checkpoints.service import CheckpointService
from batteryland.experiments.results.service import ResultService
from batteryland.provider.records import PROCESS_ORIGIN, is_process_origin

LEGACY_ORIGIN = "deeplatform_process"


class _ArtifactRepository:
    def __init__(self) -> None:
        self.values: list[dict] = []
        self.upserted: dict | None = None

    def for_experiment(self, identity: str) -> list[dict]:
        return self.values

    def upsert(self, value: dict) -> dict:
        self.upserted = value | {"id": "artifact-1"}
        return self.upserted


class _CheckpointRepository:
    def bound_for_experiment(self, identity: str) -> None:
        return None


class _ExperimentRepository:
    def get(self, identity: str) -> dict:
        return {"id": identity}


class _UnitOfWork:
    def __init__(self) -> None:
        self.artifacts = _ArtifactRepository()
        self.checkpoints = _CheckpointRepository()
        self.experiments = _ExperimentRepository()


class _Units:
    def __init__(self) -> None:
        self.unit = _UnitOfWork()

    @contextmanager
    def __call__(self):
        yield self.unit


class _Files:
    def __init__(self, root: Path) -> None:
        self.root = root

    def resolve(self, relative_key: str) -> Path:
        return self.root / relative_key


class _DownloadArtifacts:
    def __init__(self, path: Path) -> None:
        self.path = path

    def download(self, identity: str) -> tuple[Path, str]:
        return self.path, self.path.name


class _ScalarSession:
    def __init__(self, row: ArtifactRow) -> None:
        self.row = row
        self.flushes = 0

    def scalar(self, statement: object) -> ArtifactRow:
        return self.row

    def flush(self) -> None:
        self.flushes += 1


def artifact(
    name: str,
    origin: str,
    relative_key: str,
    *,
    kind: str = "checkpoint",
) -> dict:
    return {
        "id": f"artifact-{name}",
        "experiment_id": "experiment-1",
        "kind": kind,
        "origin": origin,
        "name": name,
        "relative_key": relative_key,
        "sha256": "a" * 64,
        "size": 1,
        "availability": "available",
        "is_directory": False,
    }


def stored_artifact(origin: str) -> ArtifactRow:
    return ArtifactRow(
        id="artifact-1",
        experiment_id="experiment-1",
        component_id=None,
        origin=origin,
        kind="checkpoint",
        name="model.safetensors",
        relative_key="model.safetensors",
        sha256="a" * 64,
        size=1,
        availability="available",
        is_directory=False,
    )


def artifact_value(origin: str) -> dict:
    return {
        "experiment_id": "experiment-1",
        "component_id": None,
        "origin": origin,
        "kind": "checkpoint",
        "name": "model.safetensors",
        "relative_key": "model.safetensors",
        "sha256": "b" * 64,
        "size": 2,
        "availability": "available",
        "is_directory": False,
    }


def test_process_origin_helper_accepts_neutral_and_legacy_values() -> None:
    assert PROCESS_ORIGIN == "provider_process"
    assert is_process_origin(PROCESS_ORIGIN)
    assert is_process_origin(LEGACY_ORIGIN)
    assert not is_process_origin("upload")
    assert not is_process_origin(None)


def test_upsert_keeps_a_legacy_process_row_compatible() -> None:
    row = stored_artifact(LEGACY_ORIGIN)
    session = _ScalarSession(row)
    repository = SqlArtifactRepository(session)  # type: ignore[arg-type]

    result = repository.upsert(artifact_value(PROCESS_ORIGIN))

    assert result["origin"] == LEGACY_ORIGIN
    assert row.sha256 == "b" * 64
    assert session.flushes == 1


def test_upsert_still_rejects_an_unrelated_origin_change() -> None:
    repository = SqlArtifactRepository(_ScalarSession(stored_artifact("upload")))  # type: ignore[arg-type]

    with pytest.raises(DomainError, match="different metadata"):
        repository.upsert(artifact_value(PROCESS_ORIGIN))


def test_result_artifact_is_written_with_the_neutral_origin() -> None:
    value = ResultService._execution_artifact_value(
        "experiment-1",
        {
            "kind": "result",
            "name": "best_result.json",
            "relative_key": "experiments/experiment-1/runs/run/best_result.json",
            "sha256": "a" * 64,
            "size": 2,
        },
    )
    assert value["origin"] == PROCESS_ORIGIN


def test_execution_artifact_is_written_with_the_neutral_origin(tmp_path: Path) -> None:
    content = b"weights"
    (tmp_path / "model.safetensors").write_bytes(content)
    units = _Units()
    service = ArtifactService(
        units=units,  # type: ignore[arg-type]
        provider=object(),  # type: ignore[arg-type]
        files=_Files(tmp_path),  # type: ignore[arg-type]
        checkpoint_limit=1024,
    )

    stored = service.register_execution_artifact(
        "experiment-1",
        {
            "kind": "checkpoint",
            "name": "model.safetensors",
            "relative_key": "model.safetensors",
            "sha256": hashlib.sha256(content).hexdigest(),
        },
    )

    assert units.unit.artifacts.upserted is not None
    assert units.unit.artifacts.upserted["origin"] == PROCESS_ORIGIN
    assert stored["origin"] == PROCESS_ORIGIN


@pytest.mark.parametrize("origin", [PROCESS_ORIGIN, LEGACY_ORIGIN])
def test_process_origin_artifacts_form_a_run_checkpoint(tmp_path: Path, origin: str) -> None:
    parent = "experiments/experiment-1/runs/run/checkpoint"
    service = CheckpointService(
        units=object(),  # type: ignore[arg-type]
        root=tmp_path / "checkpoints",
        storage_root=tmp_path,
        limit=1024,
    )
    artifacts = [
        artifact("model.safetensors", origin, f"{parent}/model.safetensors"),
        artifact("label_scaler", origin, f"{parent}/label_scaler"),
        artifact("life_class_scaler", origin, f"{parent}/life_class_scaler"),
    ]

    selected = service._run_checkpoint_files(artifacts)

    assert selected is not None
    assert {item["name"] for item in selected} == {
        "model.safetensors",
        "label_scaler",
        "life_class_scaler",
    }
    assert next(item for item in selected if item["name"] == "model.safetensors")["role"] == (
        "weights"
    )


def test_legacy_origin_scaler_is_copied_into_an_uploaded_bundle(tmp_path: Path) -> None:
    content = b"legacy-scaler"
    parent = tmp_path / "experiments" / "experiment-1" / "runs" / "run" / "checkpoint"
    parent.mkdir(parents=True)
    (parent / "label_scaler").write_bytes(content)
    units = _Units()
    units.unit.artifacts.values = [
        artifact(
            "label_scaler",
            LEGACY_ORIGIN,
            "experiments/experiment-1/runs/run/checkpoint/label_scaler",
        )
    ]
    service = CheckpointService(
        units=units,  # type: ignore[arg-type]
        root=tmp_path / "checkpoints",
        storage_root=tmp_path,
        limit=1024,
    )
    directory = tmp_path / "checkpoints" / "bundle-1"

    copied = service._copy_scaler("experiment-1", "label_scaler", directory)

    assert copied is not None
    assert copied["sha256"] == hashlib.sha256(content).hexdigest()
    assert (directory / "label_scaler").read_bytes() == content


@pytest.mark.parametrize("origin", [PROCESS_ORIGIN, LEGACY_ORIGIN])
def test_export_trusts_process_origin_scalers(tmp_path: Path, origin: str) -> None:
    scaler = tmp_path / "label_scaler"
    scaler.write_bytes(b"scaler")
    service = ModelExportService(
        settings=Settings(data_dir=tmp_path / "data"),
        units=object(),  # type: ignore[arg-type]
        artifacts=_DownloadArtifacts(scaler),  # type: ignore[arg-type]
        provider=object(),  # type: ignore[arg-type]
    )
    files = [artifact("label_scaler", origin, "label_scaler")]

    source = service._scaler_source(files, "experiment-1", "label_scaler")

    assert source is not None
    assert source[0] == scaler
    assert source[1] == "a" * 64


def test_export_does_not_trust_an_uploaded_scaler(tmp_path: Path) -> None:
    scaler = tmp_path / "label_scaler"
    scaler.write_bytes(b"scaler")
    service = ModelExportService(
        settings=Settings(data_dir=tmp_path / "data"),
        units=object(),  # type: ignore[arg-type]
        artifacts=_DownloadArtifacts(scaler),  # type: ignore[arg-type]
        provider=object(),  # type: ignore[arg-type]
    )
    files = [artifact("label_scaler", "upload", "uploads/fake/label_scaler")]

    assert service._scaler_source(files, "experiment-1", "label_scaler") is None

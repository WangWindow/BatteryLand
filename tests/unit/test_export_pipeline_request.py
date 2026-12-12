"""Exports read the workspace path from the stored execution receipt."""

from contextlib import contextmanager
from pathlib import Path

from batteryland.bundles.host import BundleReadsAdapter
from batteryland.config import Settings
from batteryland.storage.roots import StorageRoots
from tests.support import load_packaged_export_service

ModelExportService = load_packaged_export_service().ModelExportService


class Experiments:
    def __init__(self, value: dict) -> None:
        self.value = value

    def execution(self, identity: str) -> dict:
        return self.value


class Unit:
    def __init__(self, value: dict) -> None:
        self.experiments = Experiments(value)


class Units:
    def __init__(self, value: dict) -> None:
        self.value = value

    @contextmanager
    def __call__(self):
        yield Unit(self.value)


class Provider:
    def revision(self) -> str:
        return "rev-1"


def build_service(tmp_path: Path, execution: dict) -> ModelExportService:
    service = object.__new__(ModelExportService)
    service.settings = Settings(data_dir=tmp_path / "var", source_roots={"demo": tmp_path})
    service.roots = StorageRoots(service.settings.data_dir)
    service.provider = Provider()
    service.reads = BundleReadsAdapter(Units(execution))  # type: ignore[arg-type]
    return service


def runtime_root(tmp_path: Path) -> Path:
    path = tmp_path / "var" / "training" / "plugins" / "rev-1"
    path.mkdir(parents=True)
    return path


def test_new_receipt_supplies_the_shared_workspace(tmp_path: Path):
    runtime_root(tmp_path)
    run = tmp_path / "var" / "experiments" / "experiment" / "runs" / "20261207_120000_000000_abc"
    run.mkdir(parents=True)
    (run / "config.yaml").write_text("mate: {}\n", encoding="utf-8")
    workspace = tmp_path / "var" / "workspaces" / ("a" * 64)
    workspace.mkdir(parents=True)

    service = build_service(
        tmp_path,
        {
            "prepared": {"directory_ref": "experiments/experiment/runs/20261207_120000_000000_abc"},
            "receipt": {
                "directory_ref": "experiments/experiment/runs/20261207_120000_000000_abc",
                "workspace": str(workspace),
                "data_source_root": str(workspace),
                "xq_raw_root": str(workspace),
            },
        },
    )

    pipeline, error = service._pipeline_request("experiment")

    assert error is None
    assert pipeline["data_root"] == str(workspace)
    assert pipeline["xq_raw_root"] == str(workspace)
    assert pipeline["config_path"] == str(run / "config.yaml")


def test_legacy_receipt_still_uses_the_experiment_workspace(tmp_path: Path):
    runtime_root(tmp_path)
    run = tmp_path / "var" / "experiments" / "experiment" / "runs" / "experiment_20261207"
    run.mkdir(parents=True)
    (run / "config.yaml").write_text("mate: {}\n", encoding="utf-8")
    experiment = tmp_path / "var" / "experiments" / "experiment"
    workspace = experiment / "workspace"
    workspace.mkdir()
    pool = experiment / "data-pool"
    pool.mkdir()
    xq = workspace / "xq-raw"
    xq.mkdir()

    service = build_service(
        tmp_path,
        {
            "prepared": {"directory_ref": "experiments/experiment/runs/experiment_20261207"},
            "receipt": {"directory_ref": "experiments/experiment/runs/experiment_20261207"},
        },
    )

    pipeline, error = service._pipeline_request("experiment")

    assert error is None
    assert pipeline["data_root"] == str(pool)
    assert pipeline["xq_raw_root"] == str(xq)

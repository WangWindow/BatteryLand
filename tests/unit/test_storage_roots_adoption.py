"""The adopted call sites take every managed path from the storage registry.

Each test spells the location the old code computed by hand and checks the
registry helper still returns exactly that path; the module's own attribute is
then checked against the same expression so the site cannot drift back.
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

from batteryland.analysis.domain_shift.model_features import ModelFeatureExtractor
from batteryland.analysis.domain_shift.service import DomainShiftService
from batteryland.bundles import cli as bundle_cli
from batteryland.datasets.analysis.service import AnalysisService
from batteryland.providers.deeplatform.data_formats import DeeplatformDataFormats
from batteryland.storage.roots import StorageRoots


def data_directory(tmp_path: Path) -> Path:
    return tmp_path / "var"


def test_bundle_cli_uses_the_registered_bundle_and_database_paths(
    tmp_path: Path, monkeypatch
) -> None:
    data_dir = data_directory(tmp_path)
    data_dir.mkdir()
    (data_dir / "platform.sqlite").touch()
    seen: dict[str, Any] = {"roots": []}

    class RecordingBundles:
        def __init__(self, units: object, root: Path) -> None:
            seen["roots"].append(root)

        def summaries(self) -> list[dict]:
            return []

    class RecordingDatabase:
        def __init__(self, path: Path) -> None:
            seen["database"] = path
            self.unit_of_work = object()
            self.engine = SimpleNamespace(dispose=lambda: None)

    monkeypatch.setattr("batteryland.bundles.service.BundleService", RecordingBundles)
    monkeypatch.setattr("batteryland.db.database.Database", RecordingDatabase)

    bundle_cli.list_bundles(data_dir=data_dir, json_output=True)

    roots = StorageRoots(data_dir)
    assert roots.bundles == data_dir / "bundles"
    assert roots.database == data_dir / "platform.sqlite"
    # The CLI builds the disk-only service first, then rebuilds it with the database.
    assert seen["roots"] == [data_dir / "bundles", data_dir / "bundles"]
    assert seen["database"] == data_dir / "platform.sqlite"


def test_analysis_service_uses_the_registered_task_directory(tmp_path: Path) -> None:
    data_dir = data_directory(tmp_path)
    service = AnalysisService(
        cast(Any, None),
        cast(Any, None),
        source_roots={},
        formats=DeeplatformDataFormats(tmp_path / "provider"),
        data_dir=data_dir,
        workers=1,
    )
    try:
        assert StorageRoots(data_dir).analysis_tasks == data_dir / "analysis" / "tasks"
        assert service.runner.work_dir == data_dir / "analysis" / "tasks"
    finally:
        service.close()


def test_domain_shift_service_uses_the_registered_feature_cache(tmp_path: Path) -> None:
    data_dir = data_directory(tmp_path)
    service = DomainShiftService(
        cast(Any, SimpleNamespace(data_dir=data_dir)),
        cast(Any, None),
        cast(Any, SimpleNamespace()),
    )
    try:
        assert StorageRoots(data_dir).domain_shift_features == (
            data_dir / "domain-shift" / "features"
        )
        assert service.cache_dir == data_dir / "domain-shift" / "features"
    finally:
        service.close()


def test_model_feature_extractor_uses_the_registered_model_feature_cache(
    tmp_path: Path,
) -> None:
    data_dir = data_directory(tmp_path)
    extractor = ModelFeatureExtractor(
        cast(Any, SimpleNamespace(data_dir=data_dir)), cast(Any, None), cast(Any, None)
    )
    cache_key = "a" * 64
    old = data_dir / "domain-shift" / "model-features" / cache_key

    assert StorageRoots(data_dir).domain_shift_model_feature(cache_key) == old
    assert extractor.cache_dir({"cache_key": cache_key}) == old


def test_checkpoint_discovery_uses_the_registered_experiment_root(tmp_path: Path) -> None:
    data_dir = data_directory(tmp_path)
    checkpoint = data_dir / "experiments" / "exp-1" / "runs" / "run-1" / "checkpoint"
    checkpoint.mkdir(parents=True)
    (checkpoint / "model.pt").write_bytes(b"weights")
    extractor = ModelFeatureExtractor(
        cast(Any, SimpleNamespace(data_dir=data_dir)), cast(Any, None), cast(Any, None)
    )

    found = extractor._discover_checkpoints("exp-1", [])

    assert StorageRoots(data_dir).experiments == data_dir / "experiments"
    assert [item["relative_key"] for item in found] == [
        "experiments/exp-1/runs/run-1/checkpoint/model.pt"
    ]

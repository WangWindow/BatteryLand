"""The legacy (no shared workspace) branch still prepares a complete data root."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

import pytest
import yaml

from batteryland.app.config import Settings
from batteryland.common.errors import DomainError
from batteryland.experiments.training import validation
from batteryland.experiments.training.runs import TrainingRunService
from batteryland.providers.deeplatform import operations
from batteryland.providers.deeplatform.execution.coordinator import ExecutionCoordinator
from batteryland.providers.deeplatform.runtime.workspace import (
    stage_experiment_workspace,
)

COMMIT = "legacy-data-root-commit"
EXPERIMENT = "experiment-1"
NAMES = ("a.pkl", "b.pkl", "c.pkl")


@pytest.fixture(autouse=True)
def unfreeze_temporary_workspaces(tmp_path: Path):
    yield
    for path in sorted(tmp_path.rglob("*"), reverse=True):
        if path.is_dir() and not path.is_symlink():
            path.chmod(0o755)


class _Worker:
    python = Path("/python")

    def identity(self) -> dict[str, str]:
        return {"executable": "/python", "prefix": "/", "python_version": "3"}


class _Gateway:
    def managed_split_factories(self) -> frozenset[str]:
        return frozenset({"batterylifedatasetfactory"})

    def identity(self) -> str:
        return COMMIT


def _sources(tmp_path: Path) -> tuple[Path, Path, Path]:
    source = tmp_path / "source"
    source.mkdir()
    for name in NAMES:
        (source / name).write_bytes(name.encode())
    labels = tmp_path / "labels"
    labels.mkdir()
    (labels / "CALCE_labels.json").write_text('{"a.pkl": 10}', encoding="utf-8")
    seen = tmp_path / "seen"
    seen.mkdir()
    (seen / "seen.json").write_text('{"a.pkl": "seen"}', encoding="utf-8")
    return source, labels, seen


def _settings(tmp_path: Path, source: Path) -> Settings:
    return Settings(
        data_dir=tmp_path / "state",
        provider_root=tmp_path / "provider",
        source_roots={"demo": source},
    )


def _binding() -> dict[str, Any]:
    return {
        "ref": {"id": "split-1", "version": 1},
        "provider_split": {
            "dataset": "demo",
            "train": ["a.pkl"],
            "val": ["b.pkl"],
            "test": ["c.pkl"],
        },
        "sources": [],
        "members": [
            {
                "id": f"battery-{name}",
                "source_id": "source-1",
                "file_name": name,
                "root_alias": "demo",
                "relative_key": name,
            }
            for name in NAMES
        ],
    }


def _selected(source: Path, labels: Path, seen: Path, data_pool: Path) -> dict[str, Any]:
    return {
        "provider_split": _binding()["provider_split"],
        "source_roots": ["demo"],
        "batteries": [{"file_name": name, "source_path": str(source / name)} for name in NAMES],
        "metadata": {"demo": {"labels": str(labels), "seen_unseen": str(seen)}},
        "data_pool": str(data_pool),
    }


def _coordinator(settings: Settings, control: Any) -> ExecutionCoordinator:
    return ExecutionCoordinator(
        settings,
        storage_root=settings.data_dir,
        experiment_root=settings.data_dir / "experiments",
        runtime_root=settings.data_dir / "runtime",
        provider_commit=COMMIT,
        worker=_Worker(),
        supervisor=object(),
        control=control,
        identity=lambda: COMMIT,
        ensure_runtime=lambda: None,
        components=lambda: [],
        environment=lambda: {},
        data_formats=cast(Any, object()),
    )


def _materialized(
    settings: Settings, config: dict[str, Any], selected: dict[str, Any]
) -> dict[str, Any]:
    inputs = settings.data_dir / "experiments" / EXPERIMENT / "inputs"
    inputs.mkdir(parents=True)
    split_path = inputs / "split.json"
    split_path.write_text(json.dumps(selected["provider_split"]), encoding="utf-8")
    split_path.chmod(0o444)
    factories = config["datafactory"]
    for factory in factories if isinstance(factories, list) else [factories]:
        if str(factory.get("type", "")).casefold() in {
            "batterylifedatasetfactory",
            "batterylifexqdateset",
        }:
            factory.setdefault("params", {})["split_file"] = str(split_path)
    return {
        "experiment_id": EXPERIMENT,
        "intent_id": "intent-1",
        "config_path": str(inputs / "config.yaml"),
        "input_manifest_sha256": "manifest",
        "splits": {"split": {"path": str(split_path), "sha256": "0" * 64}},
        "snapshot": {
            "native_config": config,
            "resources": {"kind": "train", "splits": {"split": selected}},
            "provider_commit": COMMIT,
            "components": [],
            "requested_device": "cpu",
        },
    }


def _control(settings: Settings):
    def control(operation: str, arguments: dict[str, Any]) -> dict[str, Any]:
        assert operation == operations.PREPARE
        directory = settings.data_dir / "experiments" / EXPERIMENT / "runs" / "run"
        directory.mkdir(parents=True)
        return {"directory": str(directory), "config_sha256": "0" * 64, "runtime": {}}

    return control


def _config() -> dict[str, Any]:
    return {
        "mate": {"device": "cpu", "epochs": 1},
        "datafactory": {
            "type": "BatteryLifeDatasetFactory",
            "params": {"dataset": "demo"},
        },
    }


def test_prepare_without_shared_workspace_stages_members_and_labels(tmp_path: Path) -> None:
    source, labels, seen = _sources(tmp_path)
    settings = _settings(tmp_path, source)
    data_pool = settings.data_dir / "experiments" / EXPERIMENT / "data-pool"
    data_pool.mkdir(parents=True)
    selected = _selected(source, labels, seen, data_pool)
    materialized = _materialized(settings, _config(), selected)

    prepared = _coordinator(settings, _control(settings)).prepare(materialized)

    workspace = settings.data_dir / "experiments" / EXPERIMENT / "workspace"
    for name in NAMES:
        link = workspace / "data" / name
        assert link.is_symlink()
        assert link.resolve() == (source / name).resolve()
    assert (workspace / "Life labels" / "CALCE_labels.json").is_file()
    assert (workspace / "seen_unseen_labels" / "seen.json").is_file()
    assert prepared["workspace"] is None
    assert prepared["data_source_root"] == str(data_pool)
    saved = yaml.safe_load(
        (
            settings.data_dir / "experiments" / EXPERIMENT / "inputs" / "provider-input.yaml"
        ).read_text()
    )
    assert saved["datafactory"]["params"]["root_path"] == str(workspace)
    assert not [
        path
        for path in (settings.data_dir / "experiments" / EXPERIMENT).iterdir()
        if path.name.startswith(".tmp-")
    ]


def test_existing_workspace_member_pointing_elsewhere_is_refused(tmp_path: Path) -> None:
    source, labels, seen = _sources(tmp_path)
    provider = tmp_path / "runtime" / "datasets" / "batteryLife"
    selected = _selected(source, labels, seen, tmp_path / "data-pool")
    workspace = tmp_path / "workspace"
    stage_experiment_workspace(workspace, selected, provider)

    link = workspace / "data" / "a.pkl"
    other = tmp_path / "other.pkl"
    other.write_bytes(b"other")
    link.unlink()
    link.symlink_to(other)

    with pytest.raises(DomainError) as error:
        stage_experiment_workspace(workspace, selected, provider)

    assert error.value.symbol == "integration_precondition_failed"
    assert error.value.message == "A staged battery file differs from its source"


def test_list_form_datafactory_resolves_to_a_runnable_workspace(tmp_path: Path) -> None:
    source, _, _ = _sources(tmp_path)
    settings = _settings(tmp_path, source)
    service = TrainingRunService(settings, cast(Any, _Gateway()), cast(Any, None))
    config = _config()
    config["datafactory"] = [config["datafactory"]]

    resources = validation.resolve_resources(service, _binding(), EXPERIMENT, config)
    selected = resources["splits"]["split"]
    assert selected["workspace"] is not None
    assert selected["data_pool"] is None

    prepared = _coordinator(settings, _control(settings)).prepare(
        _materialized(settings, config, selected)
    )

    workspace = Path(selected["workspace"])
    assert prepared["workspace"] == str(workspace)
    assert prepared["data_source_root"] == str(workspace)
    for name in NAMES:
        link = workspace / "data" / name
        assert link.is_symlink()
        assert link.resolve() == (source / name).resolve()

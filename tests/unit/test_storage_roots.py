"""Every replaced path computation equals the registered helper on a fixture data directory."""

from __future__ import annotations

import io
from pathlib import Path

import yaml

from batteryland.app.config import Settings
from batteryland.common.storage import ManagedArtifacts, experiment_directory
from batteryland.experiments.checkpoints.files import CheckpointFiles
from batteryland.experiments.training.materializer import ExecutionMaterializer
from batteryland.providers.deeplatform.provider.seeds import runtime_directory
from batteryland.storage.roots import StorageRoots


def roots(tmp_path: Path) -> StorageRoots:
    return StorageRoots(tmp_path / "var")


def test_container_database_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.database == value.data_dir / "platform.sqlite"


def test_container_bundles_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.bundles == value.data_dir / "bundles"


def test_container_training_directory_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.training == value.data_dir / "training"


def test_container_experiment_root_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.experiments == value.data_dir / "experiments"
    assert value.experiment("exp-1") == experiment_directory(value.experiments, "exp-1")


def test_experiment_root_override_is_honoured(tmp_path: Path) -> None:
    custom = tmp_path / "custom-experiments"
    value = StorageRoots(tmp_path / "var", custom)

    assert value.experiments == custom
    assert value.inputs("exp-1") == custom / "exp-1" / "inputs"


def test_container_fingerprint_cache_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.fingerprint_cache == value.data_dir / "cache" / "fingerprints.json"


def test_container_checkpoints_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.checkpoints == value.data_dir / "checkpoints"
    assert value.checkpoint("bundle") == CheckpointFiles(value.checkpoints).directory("bundle")


def test_gateway_plugin_runtime_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.training_plugins == value.data_dir / "training" / "plugins"
    assert value.plugin_runtime("revision") == runtime_directory(value.training_plugins, "revision")


def test_gateway_runtime_marker_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.runtime_marker == (
        value.data_dir / "training" / "plugins" / ".batteryland-active-runtime"
    )


def test_gateway_provider_caches_match_the_old_paths(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.training_cache == value.data_dir / "training" / "cache"
    for name in ("matplotlib", "huggingface", "wandb", "xq"):
        assert value.provider_cache(name) == value.data_dir / "training" / "cache" / name


def test_materializer_inputs_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    materializer = ExecutionMaterializer(value.experiments, value.data_dir)
    materialized = materializer.materialize(
        "exp-1",
        "intent-1",
        {"native_config": {"mate": {"device": "cpu"}}, "resources": {}},
    )

    assert Path(materialized["config_path"]).parent == (
        value.data_dir / "experiments" / "exp-1" / "inputs"
    )
    assert value.inputs("exp-1") == Path(materialized["config_path"]).parent
    manifest = value.input_file("exp-1", "manifest.json")
    assert manifest.is_file()
    config = yaml.safe_load(value.input_file("exp-1", "config.yaml").read_text())
    assert config["mate"]["experiment_root"] == str(value.data_dir / "experiments/exp-1/runs")
    assert value.runs("exp-1") == value.data_dir / "experiments" / "exp-1" / "runs"


def test_runs_pretrain_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.pretrain("exp-1") == value.inputs("exp-1") / "pretrain"


def test_runs_data_pool_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.data_pool("exp-1") == value.data_dir / "experiments" / "exp-1" / "data-pool"


def test_execution_experiment_workspace_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.experiment_workspace("exp-1") == (
        value.data_dir / "experiments" / "exp-1" / "workspace"
    )


def test_runs_run_directory_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.run("exp-1", "run-1") == (
        value.data_dir / "experiments" / "exp-1" / "runs" / "run-1"
    )


def test_export_root_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.exports == value.data_dir / "exports"
    assert value.export_file("archive.zip") == value.data_dir / "exports" / "archive.zip"


def test_export_workspaces_root_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.workspaces == value.data_dir / "workspaces"
    assert value.workspace("fingerprint") == value.data_dir / "workspaces" / "fingerprint"


def test_execution_shared_workspace_root_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    old = (value.data_dir / "workspaces").resolve()
    assert value.workspaces.resolve() == old


def test_analysis_task_directory_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.analysis_tasks == value.data_dir / "analysis" / "tasks"


def test_domain_shift_feature_directories_match_the_old_paths(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.domain_shift_features == value.data_dir / "domain-shift" / "features"
    assert value.domain_shift_model_features == (value.data_dir / "domain-shift" / "model-features")
    assert value.domain_shift_model_feature("key") == (
        value.data_dir / "domain-shift" / "model-features" / "key"
    )


def test_database_backups_match_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.backups == value.data_dir / "backups"


def test_logs_match_the_old_setting(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.logs == value.data_dir / "logs"
    assert Settings(data_dir=value.data_dir).log_directory == value.logs


def test_scheduler_node_id_matches_the_old_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.scheduler == value.data_dir / "scheduler"
    assert value.scheduler_node_id == value.data_dir / "scheduler" / "node-id"


def test_uploads_match_the_upload_staging_path(tmp_path: Path) -> None:
    value = roots(tmp_path)
    value.uploads.mkdir(parents=True)
    saved = ManagedArtifacts(value.data_dir).save(io.BytesIO(b"payload"), "weights.bin", 1024)

    assert value.upload(saved["id"], "weights.bin") == value.data_dir / saved["relative_key"]
    assert value.upload(saved["id"], "weights.bin").is_file()


def test_legacy_inputs_matches_the_old_receipt_layout(tmp_path: Path) -> None:
    value = roots(tmp_path)
    assert value.legacy_inputs == value.data_dir / "inputs"

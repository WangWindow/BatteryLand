"""Direct preflight checks for mutated managed inputs.

Each test builds the smallest valid legacy-workspace managed execution fixture,
proves it passes intact, then mutates exactly one staged input.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform.execution.preflight import (
    PreflightContext,
    verify_preflight,
)
from batteryland.storage.roots import StorageRoots

EXPERIMENT = "experiment-1"


def _context(tmp_path: Path) -> PreflightContext:
    roots = StorageRoots(tmp_path / "state", tmp_path / "experiments")
    runtime = tmp_path / "runtime"
    return PreflightContext(
        roots=roots,
        runtime=runtime,
        provider_data_root=runtime / "datasets/batteryLife",
        expected_split_path=roots.input_file(EXPERIMENT, "split.json"),
        expected_experiment_id=EXPERIMENT,
    )


def _managed_fixture(tmp_path: Path) -> tuple[PreflightContext, dict, dict]:
    context = _context(tmp_path)
    reference = {
        "dataset": "demo",
        "train": ["battery.pkl"],
        "val": ["val.pkl"],
        "test": ["test.pkl"],
    }
    assert context.expected_split_path is not None
    split_path = context.expected_split_path
    split_path.parent.mkdir(parents=True)
    split_path.write_text(json.dumps(reference), encoding="utf-8")
    split_path.chmod(0o444)

    workspace = context.roots.experiment_workspace(EXPERIMENT)
    (workspace / "data").mkdir(parents=True)
    source = tmp_path / "cells" / "battery.pkl"
    source.parent.mkdir()
    source.write_bytes(b"battery")
    (workspace / "data" / "battery.pkl").symlink_to(source)

    config = {
        "mate": {"device": "cpu"},
        "task": {"type": "BatteryLifeRun"},
        "datafactory": {
            "type": "BatteryLifeDatasetFactory",
            "params": {"dataset": "demo", "split_file": str(split_path)},
        },
    }
    selected = {
        "provider_split": reference,
        "data_pool": str(context.roots.data_pool(EXPERIMENT)),
        "batteries": [{"file_name": "battery.pkl", "source_path": str(source)}],
    }
    return context, config, {"kind": "train", "splits": {"split": selected}}


def _checkpoint_fixture(
    tmp_path: Path,
) -> tuple[PreflightContext, dict, dict, Path, bytes]:
    context = _context(tmp_path)
    assert context.expected_experiment_id is not None
    pretrain = context.roots.pretrain(context.expected_experiment_id)
    pretrain.mkdir(parents=True)
    content = b"same-size-weights"
    weights = pretrain / "model.safetensors"
    weights.write_bytes(content)
    config = {
        "mate": {"device": "cpu", "pretrain_path": str(pretrain)},
        "task": {"type": "BatteryLifeFinetune"},
    }
    resources = {
        "kind": "train",
        "checkpoint": {
            "bundle_id": "bundle-1",
            "directory": str(pretrain),
            "files": [
                {
                    "role": "weights",
                    "name": "model.safetensors",
                    "sha256": hashlib.sha256(content).hexdigest(),
                    "size": len(content),
                }
            ],
        },
    }
    return context, config, resources, weights, content


def test_intact_managed_fixture_passes(tmp_path: Path) -> None:
    context, config, resources = _managed_fixture(tmp_path)

    verify_preflight(context, config, resources)


def test_managed_split_bound_to_another_path_is_rejected(tmp_path: Path) -> None:
    context, config, resources = _managed_fixture(tmp_path)
    config["datafactory"]["params"]["split_file"] = str(tmp_path / "elsewhere.json")

    with pytest.raises(DomainError) as error:
        verify_preflight(context, config, resources)

    assert error.value.symbol == "integration_precondition_failed"
    assert error.value.message == "Execution config does not reference its managed split file"


def test_managed_split_content_mismatch_is_rejected(tmp_path: Path) -> None:
    context, config, resources = _managed_fixture(tmp_path)
    assert context.expected_split_path is not None
    split_path = context.expected_split_path
    split_path.chmod(0o644)
    split_path.write_text(
        json.dumps(
            {
                "dataset": "demo",
                "train": ["battery.pkl"],
                "val": ["tampered.pkl"],
                "test": ["test.pkl"],
            }
        ),
        encoding="utf-8",
    )
    split_path.chmod(0o444)

    with pytest.raises(DomainError) as error:
        verify_preflight(context, config, resources)

    assert error.value.symbol == "integration_precondition_failed"
    assert error.value.message == (
        "Managed split file is missing, writable or differs from the validated split"
    )


def test_checkpoint_same_size_content_mismatch_is_rejected(tmp_path: Path) -> None:
    context, config, resources, weights, content = _checkpoint_fixture(tmp_path)
    verify_preflight(context, config, resources)

    weights.write_bytes(b"X" + content[1:])

    assert weights.stat().st_size == len(content)
    with pytest.raises(DomainError) as error:
        verify_preflight(context, config, resources)

    assert error.value.symbol == "integration_precondition_failed"
    assert error.value.message == "A staged checkpoint file differs from its identity"


def test_symlinked_experiment_workspace_is_rejected(tmp_path: Path) -> None:
    context, config, resources = _managed_fixture(tmp_path)
    assert context.expected_experiment_id is not None
    workspace = context.roots.experiment_workspace(context.expected_experiment_id)
    moved = tmp_path / "moved-workspace"
    workspace.rename(moved)
    workspace.symlink_to(moved)

    with pytest.raises(DomainError) as error:
        verify_preflight(context, config, resources)

    assert error.value.symbol == "integration_precondition_failed"
    assert error.value.message == "Training data pool is outside its managed root"


def test_substituted_pool_member_is_rejected(tmp_path: Path) -> None:
    context, config, resources = _managed_fixture(tmp_path)
    assert context.expected_experiment_id is not None
    link = (
        context.roots.experiment_workspace(context.expected_experiment_id) / "data" / "battery.pkl"
    )
    link.unlink()
    replacement = tmp_path / "cells" / "replacement.pkl"
    replacement.write_bytes(b"not-the-staged-battery")
    link.symlink_to(replacement)

    with pytest.raises(DomainError) as error:
        verify_preflight(context, config, resources)

    assert error.value.symbol == "integration_precondition_failed"
    assert error.value.message == "A staged battery file differs from its source"


def test_missing_pool_member_is_rejected(tmp_path: Path) -> None:
    context, config, resources = _managed_fixture(tmp_path)
    assert context.expected_experiment_id is not None
    link = (
        context.roots.experiment_workspace(context.expected_experiment_id) / "data" / "battery.pkl"
    )
    link.unlink()

    with pytest.raises(DomainError) as error:
        verify_preflight(context, config, resources)

    assert error.value.symbol == "integration_precondition_failed"
    assert error.value.message == "A staged battery file is missing"

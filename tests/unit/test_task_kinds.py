"""Task semantics are one table, and provider tasks cannot silently skip a checkpoint."""

import ast
from pathlib import Path

import pytest

from batteryland.providers.deeplatform.constants import (
    BOUND_CHECKPOINT_PLACEHOLDER,
    DEFAULT_TASK_KIND,
    EVALUATE,
    FEDERATED,
    FINETUNE,
    TRAIN,
    evaluation_only,
    kind_for_config,
    requires_checkpoint,
    task_kind,
    with_pretrain_placeholder,
)

PROVIDER_TASKS = Path(__file__).resolve().parents[2] / "src/deeplatform/task"


def test_known_tasks_have_explicit_semantics() -> None:
    assert task_kind("BatteryLifeRun") == TRAIN
    assert task_kind("batterylifefinetune") == FINETUNE
    assert task_kind("BatteryLifeEvaluate") == EVALUATE
    assert task_kind("BatteryLifeFederated") == FEDERATED
    assert task_kind("LPFT") == FINETUNE


def test_federated_has_its_own_kind_and_an_optional_checkpoint() -> None:
    descriptor = kind_for_config({"task": {"type": "BatteryLifeFederated"}})
    assert descriptor.kind == "federated"
    assert descriptor.requires_checkpoint is False
    assert descriptor.evaluation_only is False


def test_unknown_tasks_get_the_neutral_training_fallback() -> None:
    fallback = task_kind("SomeFutureProviderTask")
    assert fallback == DEFAULT_TASK_KIND
    assert fallback.kind == "train"
    assert not fallback.requires_checkpoint
    assert not fallback.evaluation_only


def test_config_helpers_share_the_same_table() -> None:
    finetune = {"task": {"type": "lPfT"}}
    assert requires_checkpoint(finetune)
    assert not evaluation_only(finetune)
    evaluate = {"task": {"type": "batterylifeevaluate"}}
    assert requires_checkpoint(evaluate)
    assert evaluation_only(evaluate)
    run = {"task": {"type": "batteryliferun"}}
    assert not requires_checkpoint(run)
    assert not evaluation_only(run)
    assert kind_for_config({"task": {"type": "unknown"}}) == DEFAULT_TASK_KIND


def test_checkpoint_tasks_get_a_resolvable_pretrain_placeholder() -> None:
    config = {"mate": {"pretrain_path": "/user/supplied"}, "task": {"type": "BatteryLifeFinetune"}}
    resolved = with_pretrain_placeholder(config)
    assert resolved["mate"]["pretrain_path"] == BOUND_CHECKPOINT_PLACEHOLDER
    assert config["mate"]["pretrain_path"] == "/user/supplied"

    train = {"mate": {}, "task": {"type": "BatteryLifeRun"}}
    assert with_pretrain_placeholder(train) is train


def _task_classes(path: Path) -> list[tuple[str, str]]:
    source = path.read_text(encoding="utf-8")
    tree = ast.parse(source, filename=str(path))
    found = []
    for node in tree.body:
        if not isinstance(node, ast.ClassDef):
            continue
        snippet = ast.get_source_segment(source, node) or ""
        if "context.pretrain_path" in snippet:
            found.append((path.name, node.name))
    return found


def test_provider_tasks_reading_context_pretrain_path_require_a_checkpoint() -> None:
    if not PROVIDER_TASKS.is_dir():
        pytest.skip("DeepPlatform checkout is not available")

    discovered = []
    offenders = []
    for path in sorted(PROVIDER_TASKS.glob("*.py")):
        if path.name.startswith(("_", ".")):
            continue
        for filename, name in _task_classes(path):
            discovered.append(name.casefold())
            if not task_kind(name).requires_checkpoint:
                offenders.append(f"{filename}:{name}")

    assert {"batterylifeevaluate", "batterylifefinetune", "lpft"} <= set(discovered)
    assert not offenders, (
        "Provider tasks read context.pretrain_path but are not registered as checkpoint "
        f"tasks in constants.py: {offenders}"
    )

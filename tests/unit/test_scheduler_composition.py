"""The scheduler composition rejects ambiguous job-kind registrations."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from batteryland.composition.scheduler import _validate_adapters


def adapter(kind: str) -> tuple[SimpleNamespace, SimpleNamespace]:
    return SimpleNamespace(kind=kind), SimpleNamespace(kind=kind)


def test_accepts_one_matching_backend_and_executor_per_kind() -> None:
    backends, executors = _validate_adapters(
        [adapter("train"), adapter("analysis_index")],
    )

    assert [backend.kind for backend in backends] == ["train", "analysis_index"]
    assert [executor.kind for executor in executors] == ["train", "analysis_index"]


def test_rejects_a_backend_and_executor_with_different_kinds() -> None:
    with pytest.raises(ValueError, match="kind mismatch"):
        _validate_adapters(
            [(SimpleNamespace(kind="train"), SimpleNamespace(kind="analysis_index"))],
        )


def test_rejects_a_kind_registered_twice() -> None:
    with pytest.raises(ValueError, match="Duplicate scheduler job kind: 'train'"):
        _validate_adapters([adapter("train"), adapter("train")])

"""A training child is confined to the GPU it was scheduled on."""

from __future__ import annotations

import pytest

from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform.execution.coordinator import _pinned_device


@pytest.mark.parametrize(
    ("device", "expected"),
    [("cuda:0", "0"), ("cuda:3", "3"), ("cpu", None), ("auto", None), (None, None), (7, None)],
)
def test_without_a_visibility_list_the_physical_index_is_used(device: object, expected) -> None:
    assert _pinned_device(device, {}) == expected


def test_the_platform_visibility_list_is_followed_entry_by_entry() -> None:
    visible = {"CUDA_VISIBLE_DEVICES": "2, 3"}
    assert _pinned_device("cuda:0", visible) == "2"
    assert _pinned_device("cuda:1", visible) == "3"


def test_uuid_tokens_pass_through_unchanged() -> None:
    visible = {"CUDA_VISIBLE_DEVICES": "GPU-aaaa, GPU-bbbb"}
    assert _pinned_device("cuda:1", visible) == "GPU-bbbb"


def test_a_device_the_platform_cannot_see_is_refused() -> None:
    with pytest.raises(DomainError) as error:
        _pinned_device("cuda:2", {"CUDA_VISIBLE_DEVICES": "2,3"})
    assert error.value.symbol == "integration_precondition_failed"

import os

import pytest

from batteryland.common import capabilities


def test_process_group_check_names_missing_facilities(monkeypatch) -> None:
    monkeypatch.delattr(os, "killpg", raising=False)
    with pytest.raises(capabilities.UnsupportedPlatformError, match="killpg"):
        capabilities.require_process_groups()


def test_process_group_check_passes_on_this_platform() -> None:
    capabilities.require_process_groups()


def test_resource_limit_check_names_missing_rlimit(monkeypatch) -> None:
    monkeypatch.setattr(capabilities, "_resource", None)
    with pytest.raises(capabilities.UnsupportedPlatformError, match="resource module"):
        capabilities.require_resource_limits()


def test_resource_limit_check_passes_on_this_platform() -> None:
    capabilities.require_resource_limits()

"""Provider selection is a name in settings, resolved lazily through the registry."""

from __future__ import annotations

import types
from dataclasses import replace
from pathlib import Path

import pytest

from batteryland.app.config import Settings
from batteryland.providers import registry
from batteryland.providers.registry import ProviderSelectionError, load_provider


def test_default_provider_is_deeplatform(tmp_path: Path) -> None:
    settings = Settings(data_dir=tmp_path / "state")

    assert settings.provider == "deeplatform"
    provider = load_provider(settings)
    assert type(provider).__name__ == "DeeplatformGateway"
    assert provider.revision()
    assert provider.facts().name == "deeplatform"


def test_environment_selects_the_provider_name(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("BATTERYLAND_PROVIDER", "deeplatform")

    settings = Settings.from_env(tmp_path / "state")

    assert settings.provider == "deeplatform"
    assert load_provider(settings).facts().name == "deeplatform"


def test_environment_name_is_forwarded_to_the_lazy_import(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("BATTERYLAND_PROVIDER", "deeplatform")
    settings = Settings.from_env(tmp_path / "state")
    sentinel = object()
    imported: list[str] = []
    module = types.ModuleType("batteryland.providers.deeplatform.gateway")

    def create_provider(configuration, *, experiment_root, storage_root):
        assert configuration is settings
        assert experiment_root == tmp_path / "experiments"
        assert storage_root == tmp_path / "state"
        return sentinel

    module.create_provider = create_provider  # type: ignore[attr-defined]

    def import_module(name: str):
        imported.append(name)
        return module

    monkeypatch.setattr(registry.importlib, "import_module", import_module)

    provider = load_provider(
        settings,
        experiment_root=tmp_path / "experiments",
        storage_root=tmp_path / "state",
    )

    assert provider is sentinel
    assert imported == ["batteryland.providers.deeplatform.gateway"]


def test_unknown_provider_name_fails_with_a_clear_error(tmp_path: Path) -> None:
    settings = replace(Settings(data_dir=tmp_path / "state"), provider="missing")

    with pytest.raises(ProviderSelectionError) as error:
        load_provider(settings)

    assert "missing" in str(error.value)
    assert "BATTERYLAND_PROVIDER" in str(error.value)


def test_malformed_provider_name_is_refused_before_importing(tmp_path: Path) -> None:
    settings = replace(Settings(data_dir=tmp_path / "state"), provider="../escape")

    with pytest.raises(ProviderSelectionError) as error:
        load_provider(settings)

    assert "BATTERYLAND_PROVIDER" in str(error.value)


def test_module_factory_name_loads_a_provider_outside_the_plugin_package(
    tmp_path: Path,
) -> None:
    settings = replace(
        Settings(data_dir=tmp_path / "state"),
        provider="tests.providers.fake_provider:create_provider",
    )

    provider = load_provider(settings)

    assert type(provider).__name__ == "FakeProvider"
    assert provider.facts().name == "fake"


def test_module_factory_name_is_forwarded_to_the_lazy_import(tmp_path: Path, monkeypatch) -> None:
    settings = replace(
        Settings(data_dir=tmp_path / "state"),
        provider="example_provider:make_provider",
    )
    sentinel = object()
    imported: list[str] = []
    module = types.ModuleType("example_provider")

    def make_provider(configuration, *, experiment_root, storage_root):
        assert configuration is settings
        assert experiment_root == tmp_path / "experiments"
        assert storage_root == tmp_path / "state"
        return sentinel

    module.make_provider = make_provider  # type: ignore[attr-defined]

    monkeypatch.setattr(
        registry.importlib, "import_module", lambda name: imported.append(name) or module
    )

    provider = load_provider(
        settings,
        experiment_root=tmp_path / "experiments",
        storage_root=tmp_path / "state",
    )

    assert provider is sentinel
    assert imported == ["example_provider"]


def test_qualified_provider_errors_name_the_setting(tmp_path: Path) -> None:
    settings = replace(
        Settings(data_dir=tmp_path / "state"),
        provider="missing_provider:create_provider",
    )

    with pytest.raises(ProviderSelectionError) as error:
        load_provider(settings)

    message = str(error.value)
    assert "BATTERYLAND_PROVIDER" in message
    assert "missing_provider" in message


def test_missing_factory_is_refused_with_a_clear_error(tmp_path: Path) -> None:
    settings = replace(
        Settings(data_dir=tmp_path / "state"),
        provider="tests.providers.fake_provider:missing",
    )

    with pytest.raises(ProviderSelectionError) as error:
        load_provider(settings)

    message = str(error.value)
    assert "BATTERYLAND_PROVIDER" in message
    assert "missing" in message


@pytest.mark.parametrize(
    "value",
    ["tests.providers.fake_provider:", ":create_provider", "a:b:c", "module:not-a-name"],
)
def test_malformed_module_factory_names_are_refused(tmp_path: Path, value: str) -> None:
    settings = replace(Settings(data_dir=tmp_path / "state"), provider=value)

    with pytest.raises(ProviderSelectionError) as error:
        load_provider(settings)

    assert "BATTERYLAND_PROVIDER" in str(error.value)

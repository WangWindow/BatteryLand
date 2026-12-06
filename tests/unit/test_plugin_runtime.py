import json
from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform.provider.seeds import initialize_runtime

COMMIT = "provider-test-commit"


def test_runtime_seeds_default_code_and_factory_seed_once_without_overwriting(
    tmp_path: Path, settings
):
    runtime = tmp_path / "plugins"
    initialize_runtime(settings.provider_root, runtime, COMMIT)

    base = runtime / "components/datafactory/BatteryLifeDataset.py"
    seed = runtime / "components/datafactory/batterylife_custom.py"
    split = runtime / "datasets/batteryLife/data_split/CALCE.json"
    manifest = json.loads((runtime / ".batteryland-runtime.json").read_text())
    assert base.is_file() and seed.is_file() and split.is_file()
    assert manifest["provider_commit"] == COMMIT
    assert (runtime / "components/__init__.py").is_file()
    assert (runtime / "tools/component_upload.py").is_file()
    assert "BATTERYLAND_DATA_ROOT" in (runtime / "utils/sync_flat_symlinks.py").read_text()

    base.write_text("user-edited default", encoding="utf-8")
    initialize_runtime(settings.provider_root, runtime, COMMIT)

    assert base.read_text(encoding="utf-8") == "user-edited default"


def test_existing_runtime_gains_a_new_local_seed(tmp_path: Path, settings):
    runtime = tmp_path / "plugins"
    initialize_runtime(settings.provider_root, runtime, COMMIT)
    seed = runtime / "components/datafactory/batteryland_xq_raw_root.py"
    assert seed.is_file()

    manifest_path = runtime / ".batteryland-runtime.json"
    manifest = json.loads(manifest_path.read_text())
    manifest["files"] = [item for item in manifest["files"] if item["path"] != str(seed)]
    manifest_path.write_text(json.dumps(manifest))
    seed.unlink()

    initialize_runtime(settings.provider_root, runtime, COMMIT)

    assert seed.is_file()
    refreshed = json.loads(manifest_path.read_text())
    assert any(item["path"] == str(seed) for item in refreshed["files"])


def test_runtime_refuses_to_reseed_from_another_provider_revision(tmp_path: Path, settings):
    runtime = tmp_path / "plugins"
    initialize_runtime(settings.provider_root, runtime, COMMIT)

    with pytest.raises(DomainError) as error:
        initialize_runtime(settings.provider_root, runtime, "different-provider-commit")

    assert error.value.symbol == "integration_precondition_failed"

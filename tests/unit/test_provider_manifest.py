import shutil
import subprocess
import sys
from dataclasses import replace
from pathlib import Path

import pytest

from batteryland.common.errors import DomainError
from batteryland.providers.deeplatform import bridge, provider_manifest
from batteryland.providers.deeplatform.gateway import PROVIDER_COMMIT, DeeplatformGateway

REPO_ROOT = Path(__file__).resolve().parents[2]
PROVIDER = REPO_ROOT / "src/deeplatform"


def provider_copy(tmp_path: Path) -> Path:
    destination = tmp_path / "provider-copy"
    shutil.copytree(
        PROVIDER,
        destination,
        ignore=shutil.ignore_patterns(".git", "__pycache__", "*.pyc"),
    )
    assert not (destination / ".git").exists()
    return destination


def run_manifest_cli(*arguments: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [
            sys.executable,
            "-m",
            "batteryland.providers.deeplatform.provider_manifest",
            *arguments,
        ],
        cwd=REPO_ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )


def test_check_passes_for_a_plain_provider_copy_and_fails_after_a_change(tmp_path):
    provider = provider_copy(tmp_path)
    matching = run_manifest_cli("--check", "--provider-root", str(provider))
    assert matching.returncode == 0, matching.stdout + matching.stderr
    assert "Provider manifest check: ok" in matching.stdout

    changed = provider / "components/datafactory/BatteryLifeDataset.py"
    changed.write_bytes(changed.read_bytes() + b"\n# local drift\n")
    refused = run_manifest_cli("--check", "--provider-root", str(provider))
    assert refused.returncode == 1
    assert "components/datafactory/BatteryLifeDataset.py" in refused.stderr
    assert "modified:" in refused.stderr


def test_bridge_can_load_the_manifest_module_without_the_api_package():
    module = bridge._provider_manifest_module()
    assert module.provider_revision() == PROVIDER_COMMIT


def test_identity_cache_skips_rehashing_while_the_listing_is_unchanged(
    tmp_path, settings, monkeypatch
):
    provider = provider_copy(tmp_path)
    gateway = DeeplatformGateway(replace(settings, provider_root=provider))
    assert gateway.identity() == PROVIDER_COMMIT

    def unexpected_hash(path: Path) -> str:
        raise AssertionError(f"identity rehashed {path} without a listing change")

    monkeypatch.setattr(provider_manifest, "_sha256", unexpected_hash)
    assert gateway.identity() == PROVIDER_COMMIT


def test_missing_covered_file_is_refused_and_named(tmp_path, settings):
    provider = provider_copy(tmp_path)
    gateway = DeeplatformGateway(replace(settings, provider_root=provider))
    (provider / "main.py").unlink()

    with pytest.raises(DomainError) as error:
        gateway.identity()
    assert error.value.symbol == "integration_precondition_failed"
    assert "missing: main.py" in error.value.message


def test_unrelated_provider_files_do_not_participate_in_the_identity(tmp_path, settings):
    provider = provider_copy(tmp_path)
    gateway = DeeplatformGateway(replace(settings, provider_root=provider))

    (provider / "examples").mkdir(exist_ok=True)
    (provider / "examples/local_example.py").write_text("value = 1\n", encoding="utf-8")
    (provider / "README.md").write_text("local notes\n", encoding="utf-8")
    assert gateway.identity() == PROVIDER_COMMIT

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from batteryland.config import Settings

FIXTURE = Path(__file__).resolve().parents[1] / "fixtures" / "bundles" / "hello"


def run(*arguments: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "batteryland.main", *arguments],
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_bundle_verify_reads_the_example_without_executing_it() -> None:
    result = run("bundle", "verify", str(FIXTURE))

    assert result.returncode == 0, result.stderr
    assert "batteryland.hello 1.0.0" in result.stdout
    assert "校验通过" in result.stdout


def test_bundle_verify_exits_nonzero_on_a_broken_manifest(tmp_path: Path) -> None:
    (tmp_path / "manifest.json").write_text("{broken", encoding="utf-8")

    result = run("bundle", "verify", str(tmp_path))

    assert result.returncode == 1
    assert "不是有效的 JSON" in result.stderr


def test_bundle_list_reads_disk_without_creating_a_database(
    settings: Settings, tmp_path: Path
) -> None:
    target = settings.data_dir / "bundles" / "batteryland.hello" / "1.0.0"
    target.parent.mkdir(parents=True)
    shutil.copytree(FIXTURE, target)

    result = subprocess.run(
        [
            sys.executable,
            "-m",
            "batteryland.main",
            "bundle",
            "list",
            "--data-dir",
            str(settings.data_dir),
            "--json",
        ],
        capture_output=True,
        text=True,
        timeout=60,
        env=os.environ
        | {"BATTERYLAND_SOURCE_ROOTS": json.dumps({"demo": str(tmp_path / "source")})},
    )

    assert result.returncode == 0, result.stderr
    payload = json.loads(result.stdout)
    assert payload["total"] == 1
    assert payload["items"][0]["id"] == "batteryland.hello"
    assert payload["items"][0]["origin"] == "on_disk"
    assert not (settings.data_dir / "platform.sqlite").exists()


def test_bundle_list_without_a_data_directory_reports_nothing(tmp_path: Path) -> None:
    result = run("bundle", "list", "--data-dir", str(tmp_path / "absent"))

    assert result.returncode == 0
    assert "没有找到捆绑包" in result.stdout

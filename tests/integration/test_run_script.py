import json
import os
import signal
import socket
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts/run.sh"
EXAMPLE = Path(__file__).resolve().parents[2] / ".env.example"
SERVICE = """#!/usr/bin/env python3
import json, os, subprocess, sys, time
from pathlib import Path
module = sys.argv[sys.argv.index('-m') + 1] if '-m' in sys.argv else ''
rest = sys.argv[sys.argv.index('-m') + 2:] if '-m' in sys.argv else []
real = os.environ.get('REAL_PYTHON')
if real and module == 'batteryland.env_file':
    os.execv(real, [real, '-m', 'batteryland.env_file', *rest])
if real and module == 'batteryland.main' and 'preflight' in rest:
    os.execv(real, [real, '-m', 'batteryland.main', *rest])
role = {
    'batteryland.main': 'backend',
}.get(module, Path(sys.argv[0]).name)
child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
Path(os.environ['LAUNCHER_RECORDS'], role + '.json').write_text(json.dumps({
    'pid': os.getpid(), 'child': child.pid, 'cwd': os.getcwd(), 'args': sys.argv[1:],
    'training': os.environ.get('BATTERYLAND_TRAINING_PYTHON'),
    'data': os.environ.get('BATTERYLAND_DATA_DIR'),
    'proxy': os.environ.get('VITE_PROXY_TARGET'),
    'sources': os.environ.get('BATTERYLAND_SOURCE_ROOTS'),
    'literal': os.environ.get('BATTERYLAND_TEST_EXEC'),
}))
if os.environ.get('FAIL_ROLE') == role:
    time.sleep(0.2)
    sys.exit(7)
time.sleep(60)
"""


@pytest.fixture
def project(tmp_path):
    root = tmp_path / "project with spaces"
    for directory in (
        "scripts",
        ".venv/bin",
        "src/batteryland_ui/node_modules/.bin",
        "tools",
        "records",
        "dataset",
    ):
        (root / directory).mkdir(parents=True)
    (root / "scripts/run.sh").write_bytes(SCRIPT.read_bytes())
    (root / ".env.example").write_bytes(EXAMPLE.read_bytes())
    for path in (root / ".venv/bin/python", root / "tools/bun"):
        path.write_text(SERVICE)
        path.chmod(0o755)
    (root / "src/batteryland_ui/node_modules/.bin/vite").touch()
    return root


def running(pid):
    try:
        return Path(f"/proc/{pid}/stat").read_text().rsplit(")", 1)[1].split()[0] != "Z"
    except FileNotFoundError:
        return False


def records(root):
    return [json.loads(path.read_text()) for path in (root / "records").glob("*.json")]


@contextmanager
def launch(root, cwd, overrides=None, arguments=()):
    environment = os.environ | {
        "PATH": str(root / "tools") + os.pathsep + os.environ["PATH"],
        "LAUNCHER_RECORDS": str(root / "records"),
        "REAL_PYTHON": sys.executable,
        "BATTERYLAND_BACKEND_PORT": "8123",
        "BATTERYLAND_UI_PORT": "5123",
        "BATTERYLAND_SOURCE_ROOTS": json.dumps({"demo": str(root / "dataset")}),
    }
    environment.pop("BATTERYLAND_ENV_FILE", None)
    environment.pop("BATTERYLAND_DATA_DIR", None)
    environment.pop("BATTERYLAND_TRAINING_PYTHON", None)
    environment.pop("BATTERYLAND_DATASET_ROOTS", None)
    environment.update(overrides or {})
    process = subprocess.Popen(
        ["bash", str(root / "scripts/run.sh"), *arguments],
        cwd=cwd,
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        start_new_session=True,
    )
    try:
        yield process
    finally:
        for pgid in [process.pid, *(value["pid"] for value in records(root))]:
            try:
                os.killpg(pgid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        process.wait(timeout=5)
        process.stdout.close()


@pytest.mark.parametrize(
    "overrides",
    [
        {},
        {
            "BATTERYLAND_DATA_DIR": "custom data",
            "BATTERYLAND_TRAINING_PYTHON": "other environment/bin/python",
        },
    ],
)
def test_launcher_uses_project_paths_and_cleans_service_groups_on_interrupt(
    project, tmp_path, overrides
):
    with launch(project, tmp_path, overrides) as process:
        deadline = time.monotonic() + 3
        while len(records(project)) < 2 and time.monotonic() < deadline:
            time.sleep(0.02)
        assert len(records(project)) == 2, "The backend and UI must start"
        backend = json.loads((project / "records/backend.json").read_text())
        frontend = json.loads((project / "records/bun.json").read_text())
        assert backend["cwd"] == str(project)
        assert frontend["cwd"] == str(project / "src/batteryland_ui")
        assert backend["data"] == str(project / overrides.get("BATTERYLAND_DATA_DIR", "var"))
        assert backend["training"] == str(
            project / overrides.get("BATTERYLAND_TRAINING_PYTHON", ".venv-training/bin/python")
        )
        assert backend["sources"] == json.dumps({"demo": str(project / "dataset")})
        assert backend["args"][-2:] == ["--port", "8123"]
        assert frontend["proxy"] == "http://127.0.0.1:8123"
        assert frontend["args"][frontend["args"].index("--host") + 1] == "0.0.0.0"
        assert "5123" in frontend["args"] and "--strictPort" in frontend["args"]
        process.send_signal(signal.SIGINT)
        process.wait(timeout=5)
        assert process.returncode == 130
        assert all(
            not running(value[key]) for value in records(project) for key in ("pid", "child")
        )


@pytest.mark.parametrize("role", ["backend", "bun"])
def test_a_service_failure_is_propagated_and_stops_the_other(project, tmp_path, role):
    with launch(project, tmp_path, {"FAIL_ROLE": role}) as process:
        output, _ = process.communicate(timeout=4)
        assert process.returncode == 7, output
        assert len(records(project)) == 2
        assert all(
            not running(value[key]) for value in records(project) for key in ("pid", "child")
        )


def occupy_port():
    """Hold a loopback port so the launcher reports it as busy."""
    listener = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)
    return listener, listener.getsockname()[1]


def test_a_busy_port_stops_before_any_service_or_data_directory_is_created(project, tmp_path):
    listener, port = occupy_port()
    try:
        with launch(project, tmp_path, {"BATTERYLAND_BACKEND_PORT": str(port)}) as process:
            output, _ = process.communicate(timeout=5)
    finally:
        listener.close()
    assert process.returncode == 2, output
    assert f"API port {port} is already in use" in output
    assert "--auto-port" in output and "BATTERYLAND_DATA_DIR" in output
    assert records(project) == []
    assert not (project / "var").exists()


def test_auto_port_moves_a_busy_port_to_the_next_free_one(project, tmp_path):
    listener, port = occupy_port()
    try:
        overrides = {"BATTERYLAND_BACKEND_PORT": str(port)}
        with launch(project, tmp_path, overrides, ("--auto-port",)) as process:
            deadline = time.monotonic() + 3
            while len(records(project)) < 2 and time.monotonic() < deadline:
                time.sleep(0.02)
            assert len(records(project)) == 2, "The backend and UI must start"
            backend = json.loads((project / "records/backend.json").read_text())
            frontend = json.loads((project / "records/bun.json").read_text())
            process.send_signal(signal.SIGINT)
            process.wait(timeout=5)
            output = process.stdout.read()
    finally:
        listener.close()
    chosen = int(backend["args"][-1])
    assert backend["args"][-2] == "--port" and chosen > port
    assert frontend["proxy"] == f"http://127.0.0.1:{chosen}"
    assert f"using API port {chosen} and UI port 5123" in output


def wait_for_records(project, count=2):
    deadline = time.monotonic() + 5
    while len(records(project)) < count and time.monotonic() < deadline:
        time.sleep(0.02)
    return records(project)


def test_first_run_creates_env_from_example_and_prints_locations(project, tmp_path):
    assert not (project / ".env").exists()
    with launch(project, tmp_path) as process:
        assert len(wait_for_records(project)) == 2, "The backend and UI must start"
        process.send_signal(signal.SIGINT)
        process.wait(timeout=5)
        output = process.stdout.read()
    env_text = (project / ".env").read_text()
    assert "BATTERYLAND_DATASET_ROOTS=/data/BatteryLife_Processed" in env_text
    assert "Created" in output and ".env" in output
    assert "Dataset roots:" in output and "Provider checkout:" in output
    assert f"Data directory: {project / 'var'}" in output


def test_start_stops_with_a_clear_message_when_no_dataset_root_is_configured(project, tmp_path):
    overrides = {"BATTERYLAND_SOURCE_ROOTS": "{}"}
    with launch(project, tmp_path, overrides) as process:
        output, _ = process.communicate(timeout=10)
    assert process.returncode == 1, output
    assert "no dataset root configured" in output
    assert "BATTERYLAND_DATASET_ROOTS" in output and "BATTERYLAND_SOURCE_ROOTS" in output
    assert records(project) == []


def test_start_stops_when_the_configured_dataset_root_does_not_exist(project, tmp_path):
    missing = tmp_path / "not-there"
    overrides = {"BATTERYLAND_SOURCE_ROOTS": json.dumps({"demo": str(missing)})}
    with launch(project, tmp_path, overrides) as process:
        output, _ = process.communicate(timeout=10)
    assert process.returncode == 1, output
    assert str(missing) in output and "does not exist" in output
    assert records(project) == []


def test_env_values_are_literal_and_never_executed(project, tmp_path):
    (project / ".env").write_text(
        "BATTERYLAND_TEST_EXEC=$(touch sentinel)\n"
        "BATTERYLAND_BACKEND_PORT=8123\n"
        "BATTERYLAND_UI_PORT=5123\n"
        f"BATTERYLAND_SOURCE_ROOTS={json.dumps({'demo': str(project / 'dataset')})}\n"
    )
    with launch(project, tmp_path) as process:
        assert len(wait_for_records(project)) == 2, "The backend and UI must start"
        process.send_signal(signal.SIGINT)
        process.wait(timeout=5)
    backend = json.loads((project / "records/backend.json").read_text())
    assert backend["literal"] == "$(touch sentinel)"
    assert not (tmp_path / "sentinel").exists()
    assert not (project / "sentinel").exists()

"""Opt-in acceptance: two real clients join a real federated room.

The server runs in-process on a free local port with uvicorn; the clients are
the production runner in client mode, each in the training interpreter with its
own split and workspace.  The test checks the wire protocol end to end and the
local ``federated-client.json`` summary each client leaves behind.
"""

from __future__ import annotations

import json
import os
import shutil
import signal
import socket
import subprocess
import sys
import threading
import time
from copy import deepcopy
from pathlib import Path
from typing import Any

import httpx
import numpy as np
import pytest
import yaml

from batteryland.app.config import DEFAULT_TRAINING_PYTHON
from batteryland.providers.deeplatform.federated.connection import JOIN_SECRET_ENV
from batteryland.providers.deeplatform.provider.identity import (
    PROVIDER_COMMIT,
    verify_identity,
)
from batteryland.providers.deeplatform.provider.seeds import initialize_runtime

ROOT = Path(__file__).resolve().parents[2]
PROVIDER = ROOT / "src" / "deeplatform"
RUNNER = ROOT / "src/batteryland/providers/deeplatform/federated/runner.py"
SOURCE = Path("/data/BatteryLife_Processed")
# Read before the test conftest scrubs BATTERYLAND_* for isolation.
_SERVER_SRC_ENV = os.environ.get("BATTERYLAND_SERVER_SRC")
SERVER_SRC = (
    Path(_SERVER_SRC_ENV).expanduser()
    if _SERVER_SRC_ENV
    else (Path.home() / "code" / "BatteryLand-server" / "src")
)
OPERATOR_TOKEN = "client-e2e-operator"

pytestmark = [pytest.mark.training, pytest.mark.gpu]

CONFIG: dict[str, Any] = {
    "mate": {"seed": 7, "device": "cuda:0", "experiment": "federated-client", "epochs": 1},
    "task": {
        "type": "BatteryLifeFederated",
        "params": {
            "strategy": {"name": "fedavg", "parameters": {}},
            "rounds": 1,
            "local_epochs": 1,
        },
    },
    "runtime": {
        "type": "accelerator",
        "name": "accelerator",
        "params": {"device": "@device"},
    },
    "datafactory": {
        "type": "BatteryLifeDatasetFactory",
        "params": {
            "dataset": "CALCE",
            "batch_size": 1,
            "num_workers": 0,
            "root_path": "datasets/batteryLife",
            "seq_len": 1,
            "eval_cycle_min": 1,
            "eval_cycle_max": 10,
            "charge_discharge_len": 30,
            "early_cycle_threshold": 10,
            "weighted_loss": False,
        },
    },
    "model": {
        "type": "CPMLP",
        "name": "model",
        "params": {
            "d_ff": 16,
            "d_model": 16,
            "charge_discharge_length": 30,
            "early_cycle_threshold": 10,
            "dropout": 0,
            "e_layers": 1,
            "d_layers": 1,
        },
    },
    "optimizers": {
        "type": "adamBuilder",
        "name": "optimizer",
        "params": {"model": "@model", "lr": 0.001},
    },
    "schedulers": {
        "type": "oneCycleLRBuilder",
        "name": "scheduler",
        "params": {"train_epochs": "@epochs", "max_lr": 0.001},
    },
    "loss": {"type": "mse"},
    "metric": [
        {"type": "mape"},
        {"type": "accuracy", "name": "acc15", "params": {"k": 0.15}},
        {"type": "rmse"},
    ],
    "validate": {
        "type": "batteryLifeValidate",
        "params": {"used_metric": {"mape": "@mape", "acc15": "@acc15", "rmse": "@rmse"}},
    },
}


def _most_free_gpu() -> str | None:
    try:
        result = subprocess.run(
            [
                "nvidia-smi",
                "--query-gpu=index,memory.used,memory.total",
                "--format=csv,noheader,nounits",
            ],
            capture_output=True,
            text=True,
            timeout=30,
        )
    except OSError, subprocess.SubprocessError:
        return None
    if result.returncode != 0:
        return None
    candidates: list[tuple[int, str]] = []
    for line in result.stdout.splitlines():
        parts = [part.strip() for part in line.split(",")]
        if len(parts) != 3:
            continue
        try:
            used, total = int(parts[1]), int(parts[2])
        except ValueError:
            continue
        candidates.append((total - used, parts[0]))
    return max(candidates)[1] if candidates else None


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def _source_file(name: str) -> Path:
    matches = sorted(SOURCE.rglob(name))
    if not matches:
        raise AssertionError(f"Selected battery file is missing: {name}")
    return matches[0]


def _stage_workspace(workspace: Path, selected: list[str]) -> None:
    """Stage the production workspace layout the data factory reads."""
    for folder in ("Life labels", "seen_unseen_labels"):
        shutil.copytree(PROVIDER / "datasets/batteryLife" / folder, workspace / folder)
    seen = workspace / "seen_unseen_labels"
    merged: dict[str, object] = {}
    for path in sorted(seen.glob("*.json")):
        if path.name == "all_seen_unseen_labels.json":
            continue
        merged.update(json.loads(path.read_text(encoding="utf-8")))
    (seen / "all_seen_unseen_labels.json").write_text(
        json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    data = workspace / "data"
    data.mkdir()
    for name in selected:
        (data / name).symlink_to(_source_file(name))


def _build_initial_model(
    training_python: Path,
    target: Path,
    parameters: dict[str, Any],
) -> None:
    """Build the tiny model once in the training interpreter and save weights."""
    script = """
import json
import sys
from pathlib import Path

from safetensors.torch import save_file

provider = Path(sys.argv[1])
sys.path.insert(0, str(provider))
from components.models.CPMLP import Model

model = Model(**json.loads(sys.argv[3]))
save_file(
    {name: value.detach().cpu().contiguous() for name, value in model.state_dict().items()},
    sys.argv[2],
)
"""
    environment = {key: value for key, value in os.environ.items() if key != "PYTHONPATH"}
    completed = subprocess.run(
        [
            str(training_python),
            "-c",
            script,
            str(PROVIDER),
            str(target),
            json.dumps(parameters),
        ],
        capture_output=True,
        text=True,
        timeout=180,
        env=environment,
    )
    assert completed.returncode == 0, completed.stderr[-4000:]
    assert target.is_file() and target.stat().st_size > 0


def _prepare_run_directory(
    directory: Path,
    workspace: Path,
    name: str,
    train: list[str],
    val: list[str],
    test: list[str],
) -> None:
    """Write one run directory exactly as the plugin's prepare leaves it."""
    directory.mkdir(parents=True)
    config = deepcopy(CONFIG)
    config["mate"]["experiment"] = f"federated-client-{name}"
    config["datafactory"]["params"]["root_path"] = str(workspace)
    (directory / "config.yaml").write_text(
        yaml.safe_dump(config, allow_unicode=True, sort_keys=False), encoding="utf-8"
    )

    folder = directory / "federated"
    folder.mkdir()
    splits: dict[str, Path] = {}
    for client_name, members in (
        ("client-1", [train[0]]),
        ("client-2", [train[1]]),
    ):
        path = folder / f"{client_name}.json"
        _write_json(
            path,
            {"dataset": "CALCE", "train": members, "val": val, "test": test},
        )
        splits[client_name] = path
    val_path = folder / "val.json"
    _write_json(val_path, {"dataset": "CALCE", "train": [], "val": val, "test": []})
    test_path = folder / "test.json"
    _write_json(test_path, {"dataset": "CALCE", "train": [], "val": [], "test": test})

    _write_json(
        directory / "federated.json",
        {
            "version": 1,
            "strategy": {"name": "fedavg", "parameters": {}},
            "rounds": 1,
            "local_epochs": 1,
            "clients": [
                {"name": client_name, "split_file": str(path)}
                for client_name, path in splits.items()
            ],
            "val": str(val_path),
            "test": str(test_path),
            "initial_weights": None,
            "selection": {"stage": "validation", "metric": "mape", "direction": "lowest"},
        },
    )


class _SumEvaluator:
    """A deterministic evaluator so the room has numeric validation/test metrics."""

    def evaluate(self, parameters: Any, stage: str) -> dict[str, float]:
        total = 0.0
        for value in parameters.values():
            detached = value.detach().cpu() if hasattr(value, "detach") else value
            total += float(np.abs(np.asarray(detached)).sum())
        return {
            "loss": total,
            f"{stage}_score": total + (0.0 if stage == "validation" else 1.0),
        }


def _evaluator_factory(_spec: Any) -> _SumEvaluator:
    return _SumEvaluator()


def _client_environment(
    *,
    runtime: Path,
    gpu: str,
    workspace: Path,
    cache: Path,
    secret: str | None,
) -> dict[str, str]:
    environment = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith("BATTERYLAND_") and key not in {"CUDA_VISIBLE_DEVICES", "PYTHONPATH"}
    }
    environment |= {
        "PYTHONPATH": os.pathsep.join([str(runtime), str(PROVIDER)]),
        "PYTHONDONTWRITEBYTECODE": "1",
        "MPLBACKEND": "Agg",
        "MPLCONFIGDIR": str(cache / "matplotlib"),
        "XDG_CACHE_HOME": str(cache),
        "OMP_NUM_THREADS": "1",
        "CUDA_VISIBLE_DEVICES": gpu,
        "BATTERYLAND_DATA_ROOT": str(workspace),
        "BATTERYLAND_ALLOWED_SOURCE_ROOTS": json.dumps([str(SOURCE.resolve())]),
        "BATTERYLAND_ENV_FILE": str(cache / "absent.env"),
    }
    if secret is not None:
        environment[JOIN_SECRET_ENV] = secret
    return environment


def _wait_for_server(server: Any, thread: threading.Thread) -> None:
    deadline = time.monotonic() + 30
    while not server.started:
        if not thread.is_alive():
            raise AssertionError("Federated server thread exited before startup")
        if time.monotonic() >= deadline:
            raise AssertionError("Federated server did not start in 30 seconds")
        time.sleep(0.05)


def test_two_real_clients_complete_a_real_room(tmp_path: Path) -> None:
    if not SOURCE.is_dir() or not DEFAULT_TRAINING_PYTHON.is_file():
        pytest.skip(
            "Federated client acceptance requires BatteryLife data and the training runtime"
        )
    if not SERVER_SRC.is_dir():
        pytest.skip(
            "Federated client acceptance requires the BatteryLand-server source; "
            "set BATTERYLAND_SERVER_SRC to its src directory"
        )
    gpu = _most_free_gpu()
    if gpu is None:
        pytest.skip("Federated client acceptance requires nvidia-smi to select a GPU")

    training_python = Path(os.path.abspath(DEFAULT_TRAINING_PYTHON))
    assert verify_identity(PROVIDER) == PROVIDER_COMMIT
    provider_split = json.loads(
        (PROVIDER / "datasets/batteryLife/data_split/CALCE.json").read_text(encoding="utf-8")
    )
    train = list(provider_split["train"])
    val = list(provider_split["val"])
    test = list(provider_split["test"])
    if len(train) < 2 or not val or not test:
        pytest.skip("CALCE split is too small for a two-client acceptance run")
    selected = [train[0], train[1], val[0], test[0]]

    model_path = tmp_path / "initial.safetensors"
    _build_initial_model(training_python, model_path, CONFIG["model"]["params"])
    initial_model = model_path.read_bytes()

    run_directories: dict[str, Path] = {}
    workspaces: dict[str, Path] = {}
    for name in ("client-1", "client-2"):
        workspace = tmp_path / f"workspace-{name}"
        _stage_workspace(workspace, selected)
        workspaces[name] = workspace
        directory = tmp_path / f"run-{name}"
        _prepare_run_directory(directory, workspace, name, train, val, test)
        run_directories[name] = directory

    runtime = tmp_path / "runtime" / PROVIDER_COMMIT
    initialize_runtime(PROVIDER, runtime, PROVIDER_COMMIT)

    sys.path.insert(0, str(SERVER_SRC))
    import uvicorn
    from batteryland_server.rooms.manager import ServerSettings
    from batteryland_server.server.app import create_app

    port = _free_port()
    base_url = f"http://127.0.0.1:{port}"
    app = create_app(
        ServerSettings(
            operator_token=OPERATOR_TOKEN,
            artifact_root=tmp_path / "server",
            max_poll_seconds=2.0,
            evaluator_factory=_evaluator_factory,
        )
    )
    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host="127.0.0.1",
            port=port,
            log_level="warning",
            access_log=False,
        )
    )
    thread = threading.Thread(target=server.run, name="federated-e2e-server", daemon=True)
    thread.start()
    processes: list[subprocess.Popen[bytes]] = []
    consoles: list[Any] = []
    try:
        _wait_for_server(server, thread)
        with httpx.Client(base_url=base_url, timeout=30) as operator:
            created = operator.post(
                "/api/v1/operator/rooms",
                headers={"Authorization": f"Bearer {OPERATOR_TOKEN}"},
                data={
                    "spec": json.dumps(
                        {
                            "name": "client acceptance",
                            "rounds": 1,
                            "local_epochs": 1,
                            "expected_clients": 2,
                            "min_updates": 2,
                            "max_concurrent": 2,
                            "join_timeout_seconds": 180,
                            "round_timeout_seconds": 300,
                            "poll_seconds": 0.1,
                            "strategy": {"name": "fedavg", "parameters": {}},
                            "evaluation": {},
                        }
                    )
                },
                files={"model": ("model.safetensors", initial_model)},
            )
            assert created.status_code == 201, created.text
            created_data = created.json()["data"]
            room_id = created_data["room_id"]
            join_secret = created_data["join_secret"]

            secret_file = tmp_path / "join-secret.txt"
            secret_file.write_text(join_secret + "\n", encoding="utf-8")
            secret_file.chmod(0o600)

            for index, name in enumerate(("client-1", "client-2")):
                directory = run_directories[name]
                environment = _client_environment(
                    runtime=runtime,
                    gpu=gpu,
                    workspace=workspaces[name],
                    cache=tmp_path / f"cache-{name}",
                    secret=None if index == 0 else join_secret,
                )
                command = [
                    str(training_python),
                    "-u",
                    str(RUNNER),
                    "--experiment-dir",
                    str(directory),
                    "--provider-root",
                    str(PROVIDER),
                    "--runtime-root",
                    str(runtime),
                    "--server",
                    base_url,
                    "--room",
                    room_id,
                    "--client",
                    name,
                ]
                if index == 0:
                    command.extend(["--join-secret-file", str(secret_file)])
                console_path = directory / "console.log"
                console = console_path.open("wb")
                consoles.append(console)
                processes.append(
                    subprocess.Popen(
                        command,
                        cwd=runtime,
                        env=environment,
                        stdin=subprocess.DEVNULL,
                        stdout=console,
                        stderr=subprocess.STDOUT,
                        start_new_session=True,
                    )
                )

            for process in processes:
                process.wait(timeout=600)
            console_texts = []
            for name in ("client-1", "client-2"):
                text = (run_directories[name] / "console.log").read_text(
                    encoding="utf-8", errors="replace"
                )
                console_texts.append(text)
            for process, name, console in zip(
                processes, ("client-1", "client-2"), console_texts, strict=True
            ):
                assert process.returncode == 0, f"{name} failed:\n{console[-8000:]}"
            assert all("Federated client round 1" in text for text in console_texts)

            progress = operator.get(
                f"/api/v1/operator/rooms/{room_id}",
                headers={"Authorization": f"Bearer {OPERATOR_TOKEN}"},
            )
            assert progress.status_code == 200, progress.text
            progress_data = progress.json()["data"]
            assert progress_data["status"] == "completed"
            assert progress_data["best_round"] == 1
            assert progress_data["uploads"] == 2
            assert {client["name"] for client in progress_data["joined"]} == {
                "client-1",
                "client-2",
            }

            result = operator.get(
                f"/api/v1/operator/rooms/{room_id}/result",
                headers={"Authorization": f"Bearer {OPERATOR_TOKEN}"},
            )
            assert result.status_code == 200, result.text
            result_data = result.json()["data"]
            assert result_data["status"] == "completed"
            assert result_data["completed_rounds"] == 1
            assert len(result_data["round_results"]) == 1
            round_result = result_data["round_results"][0]
            assert round_result["round"] == 1
            assert set(round_result["clients"]) == {"client-1", "client-2"}
            assert round_result["samples"] > 0
            assert set(round_result["client_metrics"]) == {"client-1", "client-2"}
            for metrics in (round_result["validation"], round_result["test"]):
                assert metrics
                assert all(isinstance(value, (int, float)) for value in metrics.values())

            result_file = tmp_path / "server" / room_id / "result.json"
            assert result_file.is_file()
            assert json.loads(result_file.read_text(encoding="utf-8"))["status"] == "completed"

        for name, directory in run_directories.items():
            summary = json.loads((directory / "federated-client.json").read_text(encoding="utf-8"))
            assert summary["client"] == name
            assert summary["room"] == room_id
            assert summary["status"] == "completed"
            assert summary["best_round"] == 1
            assert summary["rounds_trained"] == 1
            assert summary["failure"] is None
            [record] = summary["rounds"]
            assert record["round"] == 1
            assert record["samples"] > 0
            assert isinstance(record["metrics"]["loss"], (int, float))
            assert record["seconds"] >= 0
            status = json.loads((directory / "status.json").read_text(encoding="utf-8"))
            assert status["status"] == "completed"
    finally:
        for process in processes:
            if process.poll() is None:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        for console in consoles:
            console.close()
        server.should_exit = True
        thread.join(timeout=15)
        assert not thread.is_alive(), "Federated server did not stop"

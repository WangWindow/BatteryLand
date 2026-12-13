"""Client mode without torch: arguments, secret sourcing and task registration."""

from __future__ import annotations

import argparse
import json
import sys
import types
from pathlib import Path

import pytest
import yaml

from batteryland.providers.deeplatform.federated import connection, registry, runner
from batteryland.providers.deeplatform.federated.config import TASK_TYPE

BASE_ARGUMENTS = [
    "--experiment-dir",
    "/tmp/federated-run",
    "--server",
    "http://127.0.0.1:9317",
    "--room",
    "room-1",
    "--client",
    "client-1",
]


def _parse(*arguments: str) -> argparse.Namespace:
    return runner._parser().parse_args([*BASE_ARGUMENTS, *arguments])


def test_parser_accepts_client_mode_without_a_secret_flag() -> None:
    arguments = _parse("--join-secret-file", "/tmp/secret")

    assert arguments.server == "http://127.0.0.1:9317"
    assert arguments.room == "room-1"
    assert arguments.client == "client-1"
    assert arguments.join_secret_file == Path("/tmp/secret")

    with pytest.raises(SystemExit):
        _parse("--join-secret", "leaked")


def test_client_mode_arguments_are_required() -> None:
    with pytest.raises(SystemExit):
        runner._parser().parse_args([])
    with pytest.raises(SystemExit):
        runner._parser().parse_args(BASE_ARGUMENTS[:-2])


def test_secret_file_is_preferred_over_the_environment(tmp_path: Path) -> None:
    secret = tmp_path / "join-secret"
    secret.write_text("file-secret\n", encoding="utf-8")

    resolved = runner._client_connection(
        _parse("--join-secret-file", str(secret)),
        {connection.JOIN_SECRET_ENV: "environment-secret"},
    )

    assert resolved.join_secret == "file-secret"
    assert resolved.server == "http://127.0.0.1:9317"
    assert resolved.room == "room-1"
    assert resolved.client == "client-1"


def test_secret_can_come_from_the_environment() -> None:
    resolved = runner._client_connection(
        _parse(),
        {connection.JOIN_SECRET_ENV: "environment-secret\n"},
    )

    assert resolved.join_secret == "environment-secret"


def test_missing_secret_names_both_sources() -> None:
    with pytest.raises(SystemExit) as captured:
        runner._client_connection(_parse(), {})

    message = str(captured.value)
    assert "--join-secret-file" in message
    assert connection.JOIN_SECRET_ENV in message


def test_secret_file_must_exist_and_be_non_empty(tmp_path: Path) -> None:
    missing = tmp_path / "missing"
    with pytest.raises(SystemExit, match="cannot be read"):
        runner._client_connection(_parse("--join-secret-file", str(missing)), {})

    empty = tmp_path / "empty"
    empty.write_text("\n", encoding="utf-8")
    with pytest.raises(SystemExit, match="is empty"):
        runner._client_connection(_parse("--join-secret-file", str(empty)), {})


def test_invalid_server_url_is_refused() -> None:
    arguments = runner._parser().parse_args(
        [*BASE_ARGUMENTS[:3], "federated.test", *BASE_ARGUMENTS[4:]]
    )

    with pytest.raises(SystemExit, match="http"):
        runner._client_connection(arguments, {connection.JOIN_SECRET_ENV: "secret"})


def test_connection_activation_is_process_local(monkeypatch) -> None:
    monkeypatch.setattr(connection, "_current", None)
    with pytest.raises(RuntimeError, match="client mode"):
        connection.current()

    resolved = connection.ClientConnection(
        server="http://127.0.0.1:9317",
        room="room-1",
        client="client-1",
        join_secret="secret",
    )
    connection.activate(resolved)

    assert connection.current() is resolved


def test_install_federated_client_task_registers_the_client_class(monkeypatch) -> None:
    class FakeClientTask:
        pass

    client_module = types.ModuleType("batteryland.providers.deeplatform.federated.client")
    client_module.FederatedClientTask = FakeClientTask  # type: ignore[attr-defined]
    monkeypatch.setitem(
        sys.modules,
        "batteryland.providers.deeplatform.federated.client",
        client_module,
    )

    store: dict[str, object] = {}
    hub_module = types.ModuleType("core.register.registryhub")
    hub_module.R = types.SimpleNamespace(task=types.SimpleNamespace(_store=store))  # type: ignore[attr-defined]
    register_module = types.ModuleType("core.register")
    core_module = types.ModuleType("core")
    core_module.register = register_module  # type: ignore[attr-defined]
    register_module.registryhub = hub_module  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "core", core_module)
    monkeypatch.setitem(sys.modules, "core.register", register_module)
    monkeypatch.setitem(sys.modules, "core.register.registryhub", hub_module)

    registry.install_federated_client_task()

    assert store[TASK_TYPE.casefold()] is FakeClientTask


def test_install_for_config_only_installs_the_federated_task(monkeypatch) -> None:
    calls: list[str] = []
    monkeypatch.setattr(registry, "install_federated_client_task", lambda: calls.append("client"))

    assert registry.install_federated_client_task_for({"task": {"type": TASK_TYPE}}) is True
    assert calls == ["client"]

    assert registry.install_federated_client_task_for({"task": {"type": "Other"}}) is False
    assert registry.install_federated_client_task_for({}) is False
    assert calls == ["client"]


def _client_directory(tmp_path: Path, bound: object) -> Path:
    directory = tmp_path / "client"
    directory.mkdir()
    split = directory / "split.json"
    split.write_text('{"dataset": "CALCE", "train": [], "val": [], "test": []}', encoding="utf-8")
    config = {
        "task": {"type": TASK_TYPE},
        "datafactory": {
            "type": "BatteryLifeDatasetFactory",
            "params": {"dataset": "CALCE", "root_path": str(tmp_path), "split_file": bound},
        },
    }
    (directory / "config.yaml").write_text(yaml.safe_dump(config), encoding="utf-8")
    (directory / "federated.json").write_text(
        json.dumps({"version": 1, "client": {"name": "client-1", "split_file": str(split)}}),
        encoding="utf-8",
    )
    return directory


def test_startup_accepts_a_config_that_reads_the_clients_own_split(tmp_path: Path) -> None:
    directory = _client_directory(tmp_path, str(tmp_path / "client" / "split.json"))

    runner._verify_experiment(directory)


@pytest.mark.parametrize("bound", [None, "/tmp/another-split.json"])
def test_startup_refuses_a_config_not_bound_to_the_clients_own_split(
    tmp_path: Path, bound: object
) -> None:
    directory = _client_directory(tmp_path, bound)

    with pytest.raises(SystemExit, match="must name its own split file"):
        runner._verify_experiment(directory)

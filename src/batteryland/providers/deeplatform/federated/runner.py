"""Entry point for a federated run, executed in the training interpreter.

The plugin's ``spawn`` starts this script instead of DeepPlatform's ``main.py``
for a federated experiment.  The script only bootstraps import paths and signal
handling; :class:`frame.frame.Frame` still parses the ordinary config, builds
the model/optimizer/loss/scheduler/data factory, runs hooks and writes
``status.json``/``train.log``.  The federated task is registered in-process
under :data:`TASK_TYPE` because this lane deliberately does not add it to the
provider's task table.

Two modes share the same run directory:

* in-process rounds (the transitional platform path)::

    python runner.py --experiment-dir RUN_DIR \
        --provider-root PROVIDER_CHECKOUT --runtime-root RUNTIME_DIR

* one client joining a remote room::

    python runner.py --experiment-dir RUN_DIR \
        --provider-root PROVIDER_CHECKOUT --runtime-root RUNTIME_DIR \
        --server http://127.0.0.1:8317 --room ROOM_ID --client CLIENT_NAME \
        --join-secret-file SECRET_FILE

The join secret is read from ``--join-secret-file`` or the
``BATTERYLAND_FEDERATED_JOIN_SECRET`` environment variable, never from a
command-line argument, so it does not appear in process listings.
"""

from __future__ import annotations

import argparse
import os
import signal
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from batteryland.providers.deeplatform.federated.connection import ClientConnection


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run one federated DeepPlatform experiment",
        allow_abbrev=False,
    )
    parser.add_argument("--experiment-dir", type=Path, required=True)
    parser.add_argument(
        "--provider-root",
        type=Path,
        help="DeepPlatform checkout; defaults to BATTERYLAND_PROVIDER_ROOT",
    )
    parser.add_argument(
        "--runtime-root",
        type=Path,
        help="seeded provider runtime; defaults to BATTERYLAND_RUNTIME_ROOT",
    )
    parser.add_argument(
        "--server",
        help="federated server base URL; enables client mode with --room and --client",
    )
    parser.add_argument("--room", help="room id to join (client mode)")
    parser.add_argument(
        "--client",
        help="client name declared in federated.json (client mode)",
    )
    parser.add_argument(
        "--join-secret-file",
        type=Path,
        help="file containing the room join secret (client mode)",
    )
    return parser


def _root(argument: Path | None, variable: str, flag: str) -> Path:
    value = argument or os.environ.get(variable)
    if value is None:
        raise SystemExit(f"Missing provider path: pass {flag} or set {variable}")
    path = Path(value).expanduser().resolve()
    if not path.is_dir():
        raise SystemExit(f"Provider path is not a directory: {path}")
    return path


def _join_secret(
    path: Path | None,
    environ: Mapping[str, str] | None = None,
) -> str:
    """Read the join secret from a file or the dedicated environment variable."""
    if path is not None:
        target = path.expanduser()
        try:
            value = target.read_text(encoding="utf-8")
        except OSError as exc:
            raise SystemExit(f"Join secret file cannot be read: {target}: {exc}") from exc
        secret = value.strip()
        if not secret:
            raise SystemExit(f"Join secret file is empty: {target}")
        return secret
    from batteryland.providers.deeplatform.federated.connection import JOIN_SECRET_ENV

    source = os.environ if environ is None else environ
    secret = source.get(JOIN_SECRET_ENV, "").strip()
    if not secret:
        raise SystemExit(
            f"Missing federated join secret: pass --join-secret-file PATH or set {JOIN_SECRET_ENV}"
        )
    return secret


def _client_connection(
    arguments: argparse.Namespace,
    environ: Mapping[str, str] | None = None,
) -> ClientConnection | None:
    """Resolve client mode, or return ``None`` for the in-process runner."""
    values = (arguments.server, arguments.room, arguments.client)
    if all(value is None for value in values):
        if arguments.join_secret_file is not None:
            raise SystemExit(
                "--join-secret-file requires client mode (--server, --room and --client)"
            )
        return None
    if any(value is None for value in values):
        raise SystemExit("Client mode requires --server, --room and --client together")
    from batteryland.providers.deeplatform.federated.connection import ClientConnection

    try:
        return ClientConnection(
            server=arguments.server,
            room=arguments.room,
            client=arguments.client,
            join_secret=_join_secret(arguments.join_secret_file, environ),
        )
    except ValueError as exc:
        raise SystemExit(str(exc)) from exc


def _bootstrap(provider_root: Path, runtime_root: Path) -> None:
    source_root = Path(__file__).resolve().parents[4]
    if not (source_root / "batteryland").is_dir():
        raise SystemExit(f"BatteryLand source root is unavailable: {source_root}")
    for value in (runtime_root, provider_root, source_root):
        text = str(value)
        while text in sys.path:
            sys.path.remove(text)
    sys.path[:0] = [str(runtime_root), str(provider_root), str(source_root)]
    os.chdir(runtime_root)


def _verify_experiment(directory: Path) -> None:
    config_path = directory / "config.yaml"
    federated_path = directory / "federated.json"
    if not config_path.is_file():
        raise SystemExit(f"Experiment config is missing: {config_path}")
    if not federated_path.is_file():
        raise SystemExit(f"Federated config is missing: {federated_path}")
    import yaml

    config = yaml.safe_load(config_path.read_text(encoding="utf-8"))
    task = config.get("task") if isinstance(config, dict) else None
    declared = task.get("type") if isinstance(task, dict) else None
    from batteryland.providers.deeplatform.federated.config import TASK_TYPE

    if not isinstance(declared, str) or declared.casefold() != TASK_TYPE.casefold():
        raise SystemExit(
            f"Federated experiments require task.type = {TASK_TYPE!r}; got {declared!r}"
        )


def _run(directory: Path, connection: ClientConnection | None) -> None:
    from core.register.autodiscover import autodiscover_components
    from frame.frame import Frame

    from batteryland.providers.deeplatform.federated.connection import activate
    from batteryland.providers.deeplatform.federated.registry import (
        install_federated_client_task,
        install_federated_task,
    )

    autodiscover_components()
    # Execution must always use the engine.  The warm validation bridge calls
    # the same helper, so the class Frame.check resolves is this class.
    if connection is None:
        install_federated_task()
    else:
        activate(connection)
        install_federated_client_task()
        print(
            f"Joining federated room {connection.room} as client {connection.client} "
            f"at {connection.server}"
        )
    Frame().run_prepared(directory)


def _stop(_signum: int, _frame: object) -> None:
    """Turn both stop signals into the ordinary KeyboardInterrupt path."""
    raise KeyboardInterrupt


def main(argv: list[str] | None = None) -> int:
    arguments = _parser().parse_args(argv)
    provider_root = _root(arguments.provider_root, "BATTERYLAND_PROVIDER_ROOT", "--provider-root")
    runtime_root = _root(arguments.runtime_root, "BATTERYLAND_RUNTIME_ROOT", "--runtime-root")
    directory = arguments.experiment_dir.expanduser().resolve()
    if not directory.is_dir() or directory.is_symlink():
        raise SystemExit(f"Experiment directory is unavailable: {directory}")
    _bootstrap(provider_root, runtime_root)
    _verify_experiment(directory)
    connection = _client_connection(arguments)
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    try:
        _run(directory, connection)
    except KeyboardInterrupt:
        print("Federated experiment interrupted", file=sys.stderr)
        return 130
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

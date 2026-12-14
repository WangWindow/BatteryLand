"""Local application and maintenance entry point."""

import json
import sqlite3
import sys
from pathlib import Path
from typing import Annotated, Literal

import typer

from batteryland.app.config import Settings
from batteryland.app.logging_setup import configure_logging, log_startup_facts, terminal_colors
from batteryland.common.errors import DomainError

app = typer.Typer(
    name="batteryland",
    help="Manage the BatteryLand backend and local data.",
    no_args_is_help=True,
)

storage_app = typer.Typer(
    name="storage",
    help="Inspect the backend data directory without changing it.",
    no_args_is_help=True,
)
app.add_typer(storage_app, name="storage")


def _execute(
    command: Literal["init", "serve"],
    data_dir: Path | None,
    *,
    host: str = "127.0.0.1",
    port: int = 8000,
) -> None:
    # Keep the application composition and Alembic out of ``--help``, ``doctor`` and
    # ``preflight``; only init/serve need to construct a container or translate its
    # migration failures.
    from batteryland.app.container import Container
    from batteryland.db.migrations.integrity import MigrationIntegrityError

    try:
        settings = Settings.from_env(data_dir)
        configure_logging(settings)
        if command == "serve":
            import uvicorn

            from batteryland.api.app import create_app

            uvicorn.run(
                create_app(settings, start_monitor=True),
                host=host,
                port=port,
                workers=1,
                log_config=None,
            )
            return
        container = Container(settings)
        try:
            for problem in settings.problems():
                typer.echo(f"warning: {problem}", err=True)
            log_startup_facts(settings, container.database, container.provider)
            result = {"initialized": True, "data_dir": str(settings.data_dir)}
            typer.echo(json.dumps(result, ensure_ascii=False))
        finally:
            container.close()
    except (DomainError, MigrationIntegrityError, ValueError, OSError) as exc:
        typer.echo(
            json.dumps(
                {
                    "error": exc.symbol if isinstance(exc, DomainError) else "invalid_input",
                    "message": str(exc),
                }
            ),
            err=True,
        )
        raise typer.Exit(code=1) from exc


@app.command()
def init(
    data_dir: Annotated[Path | None, typer.Option(help="Backend data directory.")] = None,
) -> None:
    """Initialize the local database and data directory."""
    _execute("init", data_dir)


@app.command()
def serve(
    data_dir: Annotated[Path | None, typer.Option(help="Backend data directory.")] = None,
    host: Annotated[str, typer.Option(help="Address to bind the backend to.")] = "127.0.0.1",
    port: Annotated[
        int, typer.Option(min=1, max=65535, help="Port to bind the backend to.")
    ] = 8000,
) -> None:
    """Run the FastAPI backend."""
    _execute("serve", data_dir, host=host, port=port)


@app.command()
def doctor(
    data_dir: Annotated[Path | None, typer.Option(help="Backend data directory.")] = None,
) -> None:
    """Print resolved settings and deployment checks."""
    from batteryland.app.doctor import run_doctor

    try:
        settings = Settings.from_env(data_dir)
    except (DomainError, ValueError, OSError) as exc:
        typer.echo(f"Configuration error: {exc}", err=True)
        raise typer.Exit(code=1) from exc
    configure_logging(settings)
    raise typer.Exit(code=run_doctor(settings))


@storage_app.command("report")
def storage_report(
    data_dir: Annotated[Path | None, typer.Option(help="Backend data directory.")] = None,
    json_output: Annotated[
        bool, typer.Option("--json", help="Print typed records as JSON.")
    ] = False,
) -> None:
    """Print a read-only inventory and drift report for the data directory."""
    from batteryland.storage.cli import render_text
    from batteryland.storage.report import build_report

    try:
        settings = Settings.from_env(data_dir)
        report = build_report(settings.data_dir)
    except (DomainError, ValueError, OSError) as exc:
        typer.echo(f"Configuration error: {exc}", err=True)
        raise typer.Exit(code=1) from exc
    if json_output:
        typer.echo(json.dumps(report.to_dict(), ensure_ascii=False, indent=2))
        return
    typer.echo(render_text(report))


@storage_app.command("migrate")
def storage_migrate(
    data_dir: Annotated[Path | None, typer.Option(help="Backend data directory.")] = None,
    dry_run: Annotated[
        bool,
        typer.Option("--dry-run", help="List proposals only; never change any file."),
    ] = False,
    json_output: Annotated[
        bool, typer.Option("--json", help="Print typed proposals as JSON.")
    ] = False,
) -> None:
    """List migration proposals without changing anything (dry-run only)."""
    from batteryland.storage.cli import render_proposals
    from batteryland.storage.migrations import build_proposals
    from batteryland.storage.report import read_database
    from batteryland.storage.roots import StorageRoots

    if not dry_run:
        typer.echo(
            "This build only supports `batteryland storage migrate --dry-run`; "
            "nothing was changed.",
            err=True,
        )
        raise typer.Exit(code=1)
    try:
        settings = Settings.from_env(data_dir)
        roots = StorageRoots(settings.data_dir)
        proposals = ()
        if roots.database.is_file():
            try:
                with read_database(roots.database) as connection:
                    proposals = build_proposals(roots, connection)
            except sqlite3.Error as exc:
                typer.echo(
                    f"warning: database could not be read ({exc}); "
                    "only filesystem proposals are listed",
                    err=True,
                )
                proposals = build_proposals(roots, None)
        else:
            typer.echo(
                "warning: no platform.sqlite; only filesystem proposals are listed",
                err=True,
            )
            proposals = build_proposals(roots, None)
    except (DomainError, ValueError, OSError) as exc:
        typer.echo(f"Configuration error: {exc}", err=True)
        raise typer.Exit(code=1) from exc
    if json_output:
        typer.echo(
            json.dumps(
                {
                    "dry_run": True,
                    "data_dir": str(roots.data_dir),
                    "proposals": [proposal.to_dict() for proposal in proposals],
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return
    typer.echo(render_proposals(str(roots.data_dir), proposals))


@app.command(hidden=True)
def preflight(
    data_dir: Annotated[Path | None, typer.Option(help="Backend data directory.")] = None,
    dev: Annotated[
        bool, typer.Option(help="Print the development UI address instead of the served one.")
    ] = False,
) -> None:
    """Print effective locations and refuse a missing dataset root or data directory."""
    from batteryland.app.env_file import env_file_path

    try:
        settings = Settings.from_env(data_dir)
    except (DomainError, ValueError, OSError) as exc:
        typer.echo(f"Configuration error: {exc}", err=True)
        raise typer.Exit(code=1) from exc
    roots = ", ".join(f"{alias}={path}" for alias, path in sorted(settings.source_roots.items()))
    api = f"http://{settings.backend_host}:{settings.backend_port}"
    ui = f"http://{settings.ui_host}:{settings.ui_port}" if dev else f"{api}/"
    for label, value in (
        ("Data directory", settings.data_dir),
        ("Dataset roots", roots or "(none)"),
        ("Provider checkout", settings.provider_root),
        ("API", f"{api}/docs"),
        ("UI", ui),
    ):
        color = typer.colors.GREEN if label == "UI" else typer.colors.CYAN
        prefix = typer.style(f"{label}:", fg=color, bold=True)
        typer.echo(f"{prefix} {value}", color=terminal_colors(sys.stdout))
    problems = settings.fatal_problems()
    if not problems:
        return
    typer.echo("Cannot start: the deployment configuration needs attention.", err=True)
    for problem in problems:
        typer.echo(f"  - {problem}", err=True)
    typer.echo(
        f"Edit {env_file_path()} or set the corresponding BATTERYLAND_* variable, "
        "then start again.",
        err=True,
    )
    raise typer.Exit(code=1)


def main() -> None:
    app()


if __name__ == "__main__":
    main()

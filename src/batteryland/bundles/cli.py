"""``batteryland bundle`` commands: read-only inspection, never execution."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Annotated

import typer

app = typer.Typer(
    name="bundle",
    help="Inspect bundle manifests and the installed-bundle registry.",
    no_args_is_help=True,
)


@app.command("verify")
def verify(
    directory: Annotated[Path, typer.Argument(help="Bundle directory containing manifest.json.")],
    host_api: Annotated[
        str | None,
        typer.Option("--host-api", help="Host API version to check against."),
    ] = None,
) -> None:
    """Verify one bundle directory without loading or executing its code."""
    # Keep the command body's imports lazy so ``--help`` does not build services.
    from batteryland.bundles.api_version import HOST_API_VERSION
    from batteryland.bundles.manifest import ManifestError, load_manifest
    from batteryland.bundles.verify import verify_bundle

    try:
        manifest = load_manifest(directory)
    except ManifestError as exc:
        typer.echo(f"清单无法读取：{exc}", err=True)
        raise typer.Exit(code=1) from exc
    verification = verify_bundle(directory, host_api=host_api or HOST_API_VERSION)
    typer.echo(f"{manifest.id} {manifest.version}")
    if verification.ok:
        typer.echo("校验通过。")
    else:
        typer.echo("校验未通过。")
    for finding in verification.findings:
        label = "错误" if finding.severity == "error" else "警告"
        typer.echo(f"[{label}] {finding.message}", err=finding.severity == "error")
    raise typer.Exit(code=0 if verification.ok else 1)


@app.command("list")
def list_bundles(
    data_dir: Annotated[
        Path | None,
        typer.Option("--data-dir", help="Data directory containing bundles/ and platform.sqlite."),
    ] = None,
    json_output: Annotated[
        bool,
        typer.Option("--json", help="Print the summaries as JSON."),
    ] = False,
) -> None:
    """List registered and on-disk bundles with their verification result."""
    from batteryland.bundles.service import BundleService
    from batteryland.common.errors import DomainError
    from batteryland.config import Settings
    from batteryland.storage.roots import StorageRoots

    settings = Settings.from_env(data_dir)
    roots = StorageRoots(settings.data_dir)
    root = roots.bundles
    database_path = roots.database
    database = None
    service = BundleService(None, root)
    if database_path.is_file():
        from sqlalchemy.exc import OperationalError

        from batteryland.db.database import Database

        database = Database(database_path)
        try:
            service = BundleService(database.unit_of_work, root)
            summaries = service.summaries()
        except (DomainError, OperationalError) as exc:
            typer.echo(f"warning: 无法读取捆绑包登记表：{exc}", err=True)
            summaries = BundleService(None, root).summaries()
        finally:
            database.engine.dispose()
    else:
        summaries = service.summaries()

    if json_output:
        typer.echo(
            json.dumps(
                {"items": summaries, "total": len(summaries)},
                ensure_ascii=False,
                indent=2,
            )
        )
        return
    if not summaries:
        typer.echo("没有找到捆绑包。")
        return
    for summary in summaries:
        state = "通过" if summary["verification"]["ok"] else "未通过"
        typer.echo(
            f"{summary['id']} {summary['version']}  {summary['kind']}  "
            f"{summary['origin']}  {summary['status']}  校验{state}"
        )

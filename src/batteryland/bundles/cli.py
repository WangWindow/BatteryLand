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


def _with_registry(
    data_dir: Path | None,
    first_party_root: Path | None,
    action: str,
    identity: str,
    version: str | None = None,
) -> None:
    """Open the registry, sync packaged bundles and run one operator action.

    ``--first-party-root`` is a CLI/test override only: rows created from it
    reference that directory, while the default backend loads host-runtime code
    only from its own packaged first-party root, so those rows stay inspectable
    but are not loadable unless the same root is injected into the backend.
    """
    from batteryland.bundles.registry import FirstPartyRegistry
    from batteryland.common.errors import DomainError
    from batteryland.config import Settings
    from batteryland.db.database import Database
    from batteryland.storage.roots import StorageRoots

    settings = Settings.from_env(data_dir)
    roots = StorageRoots(settings.data_dir)
    database = Database(roots.database)
    database.initialize()
    try:
        registry = FirstPartyRegistry(database.unit_of_work, first_party_root)
        if action == "disable":
            # Disabling is the recovery lever for a conflicting or broken
            # registry, so sync is best-effort here only.
            try:
                registry.sync()
            except DomainError as exc:
                if exc.symbol != "conflict":
                    raise
                typer.echo(f"warning: 第一方捆绑包同步失败：{exc.message}", err=True)
        else:
            registry.sync()
        if action == "enable":
            result = registry.enable(identity)
            typer.echo(f"已启用 {identity} {result['version']}")
        elif action == "disable":
            registry.disable(identity)
            typer.echo(f"已停用 {identity}")
        else:
            result = registry.activate(identity, version or "")
            typer.echo(f"已激活 {identity} {result['version']}")
    except DomainError as exc:
        typer.echo(exc.message, err=True)
        raise typer.Exit(code=1) from exc
    finally:
        database.engine.dispose()


@app.command("enable")
def enable_bundle(
    identity: Annotated[str, typer.Argument(help="Bundle id to enable and activate.")],
    data_dir: Annotated[
        Path | None,
        typer.Option("--data-dir", help="Data directory containing platform.sqlite."),
    ] = None,
    first_party_root: Annotated[
        Path | None,
        typer.Option("--first-party-root", help="Override the packaged first-party root."),
    ] = None,
) -> None:
    """Enable one bundle and make its active/newest version active."""
    _with_registry(data_dir, first_party_root, "enable", identity)


@app.command("disable")
def disable_bundle(
    identity: Annotated[str, typer.Argument(help="Bundle id to disable.")],
    data_dir: Annotated[
        Path | None,
        typer.Option("--data-dir", help="Data directory containing platform.sqlite."),
    ] = None,
    first_party_root: Annotated[
        Path | None,
        typer.Option("--first-party-root", help="Override the packaged first-party root."),
    ] = None,
) -> None:
    """Disable every version of one bundle and clear its active row."""
    _with_registry(data_dir, first_party_root, "disable", identity)


@app.command("activate")
def activate_bundle(
    identity: Annotated[str, typer.Argument(help="Bundle id to activate.")],
    version: Annotated[str, typer.Argument(help="Installed version to activate.")],
    data_dir: Annotated[
        Path | None,
        typer.Option("--data-dir", help="Data directory containing platform.sqlite."),
    ] = None,
    first_party_root: Annotated[
        Path | None,
        typer.Option("--first-party-root", help="Override the packaged first-party root."),
    ] = None,
) -> None:
    """Verify one version, then make it the single active row for its id."""
    _with_registry(data_dir, first_party_root, "activate", identity, version)

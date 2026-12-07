"""Read-only storage report over one backend data directory and its database.

The report measures every registered root, looks for filesystem entries the
registry does not know, compares rows that reference files with what is on
disk, and describes caches and backups.  It never writes: the database is
opened with SQLite's read-only URI (or ``immutable=1`` when the WAL is empty)
and every filesystem operation is a read."""

from __future__ import annotations

import json
import os
import sqlite3
import stat
from collections import Counter
from collections.abc import Generator, Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any, Literal
from urllib.parse import quote

from batteryland.storage.roots import ROOTS, StorageRoots

Severity = Literal["ok", "info", "warning"]

AGE_BUCKETS: tuple[tuple[float, str], ...] = (
    (1.0, "1 天内"),
    (7.0, "1–7 天"),
    (30.0, "7–30 天"),
    (90.0, "30–90 天"),
    (float("inf"), "超过 90 天"),
)

_DATABASE = "platform.sqlite"
_BACKUP_GLOB = "platform-*-pre-*.sqlite"
_ACTIVE_RUNTIME = ".batteryland-active-runtime"


@dataclass(frozen=True)
class StorageRecord:
    """One typed item the CLI, doctor and future maintenance code can consume."""

    kind: str
    severity: Severity
    subject: str
    detail: str
    root: str | None = None
    size_bytes: int = 0
    file_count: int = 0
    data: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass(frozen=True)
class StorageReport:
    """The complete read-only observation of one data directory."""

    data_dir: str
    generated_at: str
    records: tuple[StorageRecord, ...]

    @property
    def roots(self) -> tuple[StorageRecord, ...]:
        return tuple(record for record in self.records if record.kind == "root")

    @property
    def findings(self) -> tuple[StorageRecord, ...]:
        return tuple(record for record in self.records if record.kind != "root")

    @property
    def warnings(self) -> tuple[StorageRecord, ...]:
        return tuple(record for record in self.records if record.severity == "warning")

    @property
    def informations(self) -> tuple[StorageRecord, ...]:
        return tuple(record for record in self.records if record.severity == "info")

    def warning_counts(self) -> dict[str, int]:
        """Count warnings by record kind, sorted by kind."""
        counts = Counter(record.kind for record in self.warnings)
        return dict(sorted(counts.items()))

    def info_counts(self) -> dict[str, int]:
        counts = Counter(record.kind for record in self.informations)
        return dict(sorted(counts.items()))

    def summary(self) -> dict[str, Any]:
        return {
            "roots": len(self.roots),
            "root_files": sum(record.file_count for record in self.roots),
            "root_bytes": sum(record.size_bytes for record in self.roots),
            "findings": len(self.findings),
            "warnings": len(self.warnings),
            "infos": len(self.informations),
        }

    def to_dict(self) -> dict[str, Any]:
        return {
            "data_dir": self.data_dir,
            "generated_at": self.generated_at,
            "summary": self.summary(),
            "records": [record.to_dict() for record in self.records],
        }


@contextmanager
def read_database(path: Path) -> Generator[sqlite3.Connection]:
    """Open ``path`` with SQLite's read-only URI and a query-only connection.

    A write attempt through this connection fails in SQLite instead of being
    merely discouraged by the caller.  When the WAL is empty (the usual case
    for a stopped backend or a consistent copy) ``immutable=1`` also keeps
    SQLite from creating ``-wal``/``-shm`` side files, so the report writes
    nothing at all.  A non-empty WAL must be replayed, so that case uses the
    normal read-only path instead of returning stale rows.
    """
    wal = path.with_name(f"{path.name}-wal")
    try:
        wal_pending = wal.is_file() and not wal.is_symlink() and wal.stat().st_size > 0
    except OSError:
        wal_pending = False
    mode = "mode=ro" if wal_pending else "mode=ro&immutable=1"
    connection = sqlite3.connect(
        f"file:{quote(str(path.resolve()))}?{mode}",
        uri=True,
        timeout=5,
    )
    try:
        connection.execute("PRAGMA query_only = ON")
        yield connection
    finally:
        connection.close()


def build_report(data_dir: Path, *, now: datetime | None = None) -> StorageReport:
    """Observe ``data_dir`` without writing to it or to its database."""
    moment = now or datetime.now(UTC)
    directory = Path(data_dir).expanduser().resolve()
    roots = StorageRoots(directory)
    records: list[StorageRecord] = []
    records.extend(_root_records(roots))
    records.extend(_unknown_records(directory, roots))

    database = directory / _DATABASE
    workspace_references: set[str] = set()
    runtime_references: set[str] = set()
    if database.is_file():
        try:
            with read_database(database) as connection:
                records.extend(_database_records(roots, directory, connection))
                workspace_references = _execution_workspace_names(connection)
                runtime_references = _runtime_references(connection)
        except sqlite3.Error as exc:
            records.append(
                StorageRecord(
                    "database_error",
                    "warning",
                    subject=str(database),
                    detail=f"无法以只读方式查询数据库：{exc}",
                )
            )
        records.append(_database_file_record(roots, moment))
    else:
        records.append(
            StorageRecord(
                "database_missing",
                "warning",
                subject=str(database),
                detail="数据目录里没有 platform.sqlite；数据库与磁盘的一致性未检查。",
            )
        )

    records.extend(_workspace_records(roots, workspace_references, moment))
    records.extend(_cache_records(roots, moment))
    records.extend(_runtime_records(roots, runtime_references, moment))
    records.extend(_backup_records(roots, moment))
    records.extend(_directory_health_records(directory))
    return StorageReport(
        data_dir=str(directory),
        generated_at=moment.isoformat(),
        records=tuple(records),
    )


def _root_records(roots: StorageRoots) -> list[StorageRecord]:
    records = []
    for root in ROOTS:
        path = root.path(roots.data_dir)
        if path.is_symlink():
            severity: Severity = "warning"
            detail = f"{path} 是符号链接；受管根目录不应是链接。"
            exists = False
        elif not path.exists():
            severity = "info"
            detail = f"{path}（{'预留，尚未创建' if root.reserved else '尚未创建'}）"
            exists = False
        elif root.kind == "file" and not path.is_file():
            severity = "warning"
            detail = f"{path} 应为文件，实际不是。"
            exists = True
        elif root.kind == "directory" and not path.is_dir():
            severity = "warning"
            detail = f"{path} 应为目录，实际不是。"
            exists = True
        else:
            severity = "ok"
            detail = f"{path} {root.description}"
            exists = True
        count, size = _file_measure(path) if root.kind == "file" else _measure(path)
        records.append(
            StorageRecord(
                "root",
                severity,
                subject=root.name,
                detail=detail,
                root=root.name,
                size_bytes=size,
                file_count=count,
                data={
                    "key": root.key,
                    "purpose": root.purpose,
                    "description": root.description,
                    "exists": exists,
                    "reserved": root.reserved,
                    "path": str(path),
                },
            )
        )
    return records


def _unknown_records(data_dir: Path, roots: StorageRoots) -> list[StorageRecord]:
    registered = [root.path(data_dir) for root in ROOTS]
    records: list[StorageRecord] = []

    def visit(directory: Path) -> None:
        try:
            entries = sorted(directory.iterdir(), key=lambda item: item.name)
        except OSError:
            return
        for entry in entries:
            if _covered(entry, registered):
                continue
            if _is_container(entry, registered):
                if entry.is_dir() and not entry.is_symlink():
                    visit(entry)
                continue
            count, size = _measure(entry)
            kind = (
                "unknown_directory" if entry.is_dir() and not entry.is_symlink() else "unknown_file"
            )
            records.append(
                StorageRecord(
                    kind,
                    "warning",
                    subject=entry.relative_to(data_dir).as_posix(),
                    detail=f"未在存储登记表中登记的{_entry_word(entry)}。",
                    size_bytes=size,
                    file_count=count,
                )
            )

    visit(data_dir)
    return records


def _database_records(
    roots: StorageRoots, data_dir: Path, connection: sqlite3.Connection
) -> list[StorageRecord]:
    records: list[StorageRecord] = []
    records.extend(_artifact_records(data_dir, connection))
    records.extend(_checkpoint_file_records(roots, connection))
    records.extend(_experiment_directory_records(roots, connection))
    records.extend(_checkpoint_directory_records(roots, connection))
    records.extend(_document_records(data_dir, connection))
    return records


def _artifact_records(data_dir: Path, connection: sqlite3.Connection) -> list[StorageRecord]:
    records = []
    rows = connection.execute(
        "SELECT id, name, relative_key, is_directory FROM artifacts ORDER BY relative_key"
    ).fetchall()
    for identity, name, relative_key, is_directory in rows:
        try:
            target = _contained(data_dir, str(relative_key))
        except ValueError:
            records.append(
                StorageRecord(
                    "artifact_invalid",
                    "warning",
                    subject=str(relative_key),
                    detail=f"产物 {identity} 的路径越出数据目录。",
                )
            )
            continue
        available = target.is_dir() if is_directory else target.is_file()
        if not available:
            records.append(
                StorageRecord(
                    "artifact_missing",
                    "warning",
                    subject=str(relative_key),
                    detail=f"产物「{name}」（{identity}）登记的文件不存在。",
                )
            )
    return records


def _checkpoint_file_records(
    roots: StorageRoots, connection: sqlite3.Connection
) -> list[StorageRecord]:
    records = []
    rows = connection.execute(
        "SELECT bundle_id, role, name, relative_key FROM checkpoint_bundle_files "
        "ORDER BY bundle_id, role"
    ).fetchall()
    for bundle_id, role, name, relative_key in rows:
        try:
            target = _contained(roots.checkpoints, str(relative_key))
        except ValueError:
            records.append(
                StorageRecord(
                    "checkpoint_file_invalid",
                    "warning",
                    subject=str(relative_key),
                    detail=f"权重包 {bundle_id} 的 {role} 路径越出 checkpoints/。",
                )
            )
            continue
        if not target.is_file():
            records.append(
                StorageRecord(
                    "checkpoint_file_missing",
                    "warning",
                    subject=str(relative_key),
                    detail=f"权重包 {bundle_id} 的 {role}「{name}」文件不存在。",
                )
            )
    return records


def _experiment_directory_records(
    roots: StorageRoots, connection: sqlite3.Connection
) -> list[StorageRecord]:
    rows = {str(row[0]) for row in connection.execute("SELECT id FROM experiments")}
    directories = _child_directories(roots.experiments)
    records = []
    for identity in sorted(directories - rows):
        records.append(
            StorageRecord(
                "experiment_directory_orphan",
                "warning",
                subject=identity,
                detail=f"实验目录 {identity} 没有对应的 experiments 行。",
            )
        )
    for identity in sorted(rows - directories):
        records.append(
            StorageRecord(
                "experiment_row_orphan",
                "warning",
                subject=identity,
                detail=f"实验行 {identity} 没有对应的目录。",
            )
        )
    return records


def _checkpoint_directory_records(
    roots: StorageRoots, connection: sqlite3.Connection
) -> list[StorageRecord]:
    rows = {str(row[0]) for row in connection.execute("SELECT id FROM checkpoint_bundles")}
    directories = _child_directories(roots.checkpoints)
    records = []
    for identity in sorted(directories - rows):
        records.append(
            StorageRecord(
                "checkpoint_directory_orphan",
                "warning",
                subject=identity,
                detail=f"权重目录 {identity} 没有对应的 checkpoint_bundles 行。",
            )
        )
    for identity in sorted(rows - directories):
        records.append(
            StorageRecord(
                "checkpoint_row_orphan",
                "warning",
                subject=identity,
                detail=f"权重包行 {identity} 没有对应的目录。",
            )
        )
    return records


def _document_records(data_dir: Path, connection: sqlite3.Connection) -> list[StorageRecord]:
    records = []
    rows = connection.execute(
        "SELECT id, storage_key FROM document_versions ORDER BY storage_key"
    ).fetchall()
    for identity, storage_key in rows:
        key = str(storage_key)
        if key.startswith("sqlite:"):
            # Inline documents: the payload lives in SQLite, so no file is expected.
            continue
        try:
            target = _contained(data_dir, key)
        except ValueError:
            records.append(
                StorageRecord(
                    "document_file_invalid",
                    "warning",
                    subject=key,
                    detail=f"文档 {identity} 的存储路径越出数据目录。",
                )
            )
            continue
        if not target.is_file():
            records.append(
                StorageRecord(
                    "document_file_missing",
                    "warning",
                    subject=key,
                    detail=f"文档 {identity} 登记的存储文件不存在。",
                )
            )
    return records


def _execution_workspace_names(connection: sqlite3.Connection) -> set[str]:
    names: set[str] = set()
    rows = connection.execute("SELECT experiment_id, prepared, receipt FROM executions").fetchall()
    for _identity, prepared, receipt in rows:
        names.update(_workspace_values(prepared))
        names.update(_workspace_values(receipt))
    return names


def _workspace_values(value: Any) -> set[str]:
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except TypeError, ValueError:
            return set()
    else:
        parsed = value
    if not isinstance(parsed, dict):
        return set()
    workspace = parsed.get("workspace")
    return {str(workspace)} if isinstance(workspace, str) and workspace else set()


def _runtime_references(connection: sqlite3.Connection) -> set[str]:
    return {
        value
        for row in connection.execute(
            "SELECT DISTINCT provider_commit FROM validated_inputs WHERE provider_commit IS NOT NULL"
        )
        if (value := str(row[0]).strip())
    }


def _workspace_records(
    roots: StorageRoots, references: set[str], moment: datetime
) -> list[StorageRecord]:
    root = roots.workspaces
    if not root.is_dir() or root.is_symlink():
        return [
            StorageRecord(
                "shared_workspace",
                "info",
                subject="workspaces",
                detail=f"{root}（尚无共享工作区）",
                root="workspaces",
                data={"count": 0, "referenced": 0, "unreferenced": 0},
            )
        ]
    entries = sorted(
        (entry for entry in root.iterdir() if entry.is_dir() and not entry.is_symlink()),
        key=lambda item: item.name,
    )
    normalised = {_normalise(path) for path in references}
    referenced = [entry for entry in entries if _normalise(entry) in normalised]
    unreferenced = [entry for entry in entries if entry not in referenced]
    count, size = _measure(root)
    records = [
        StorageRecord(
            "shared_workspace",
            "ok" if not unreferenced else "info",
            subject="workspaces",
            detail=(
                f"{len(entries)} 个共享工作区，{size} 字节；"
                f"{len(referenced)} 个仍被执行准备信息引用。"
            ),
            root="workspaces",
            size_bytes=size,
            file_count=count,
            data={
                "count": len(entries),
                "referenced": len(referenced),
                "unreferenced": len(unreferenced),
                "largest": max(
                    ((entry.name, _measure(entry)[1]) for entry in entries),
                    key=lambda item: item[1],
                    default=("", 0),
                )[0],
            },
        )
    ]
    for entry in unreferenced:
        records.append(
            StorageRecord(
                "workspace_unreferenced",
                "info",
                subject=entry.name,
                detail="没有执行准备信息引用这个共享工作区；旧回执缺指纹时难以安全清理。",
                root="workspaces",
                size_bytes=_measure(entry)[1],
            )
        )
    for reference in sorted(normalised):
        if not reference:
            continue
        path = Path(reference)
        try:
            path.relative_to(root.resolve())
        except ValueError:
            continue
        if not path.is_dir():
            records.append(
                StorageRecord(
                    "workspace_reference_missing",
                    "warning",
                    subject=reference,
                    detail="执行准备信息引用的共享工作区不存在。",
                    root="workspaces",
                )
            )
    return records


def _cache_records(roots: StorageRoots, moment: datetime) -> list[StorageRecord]:
    records: list[StorageRecord] = []
    for name in (
        "domain_shift_features",
        "domain_shift_model_features",
        "training_cache",
    ):
        record = _cache_age_record(roots, name, moment)
        if record is not None:
            records.append(record)
    exports = _cache_age_record(roots, "exports", moment, suffixes=frozenset({".zip"}))
    if exports is not None:
        records.append(exports)
    return records


def _cache_age_record(
    roots: StorageRoots,
    root_name: str,
    moment: datetime,
    *,
    suffixes: frozenset[str] | None = None,
) -> StorageRecord | None:
    root = roots.path(root_name)
    if not root.is_dir() or root.is_symlink():
        return None
    files = _files(root)
    if suffixes is not None:
        files = [path for path in files if path.suffix.casefold() in suffixes]
    buckets = _age_buckets((path for path in files), moment)
    size = sum(_file_size(path) for path in files)
    oldest = min((_age_days(path, moment) for path in files), default=0.0)
    return StorageRecord(
        "cache_age",
        "info",
        subject=root_name,
        detail=(
            f"{len(files)} 个缓存文件，{size} 字节；"
            + "，".join(f"{label} {count}" for label, count in buckets.items())
        ),
        root=root_name,
        size_bytes=size,
        file_count=len(files),
        data={"buckets": buckets, "oldest_days": round(oldest, 1)},
    )


def _runtime_records(
    roots: StorageRoots, references: set[str], moment: datetime
) -> list[StorageRecord]:
    root = roots.path("training_plugins")
    if not root.is_dir() or root.is_symlink():
        return []
    active = _active_runtime_revision(root)
    revisions = sorted(
        (entry for entry in root.iterdir() if entry.is_dir() and not entry.is_symlink()),
        key=lambda item: item.name,
    )
    records = []
    for revision in revisions:
        count, size = _measure(revision)
        retained = revision.name in references
        records.append(
            StorageRecord(
                "runtime_revision",
                "ok" if revision.name == active or retained else "info",
                subject=revision.name,
                detail=(
                    f"运行时修订 {revision.name}，{size} 字节；"
                    f"{'活动版本' if revision.name == active else '非活动'}，"
                    f"{'仍被校验输入引用' if retained else '没有校验输入引用'}。"
                ),
                root="training_plugins",
                size_bytes=size,
                file_count=count,
                data={"active": revision.name == active, "referenced": retained},
            )
        )
    buckets = _age_buckets((revision for revision in revisions), moment)
    records.append(
        StorageRecord(
            "cache_age",
            "info",
            subject="training_plugins",
            detail="，".join(f"{label} {count}" for label, count in buckets.items()),
            root="training_plugins",
            file_count=len(revisions),
            data={"unit": "revision", "buckets": buckets, "active": active},
        )
    )
    return records


def _backup_records(roots: StorageRoots, moment: datetime) -> list[StorageRecord]:
    root = roots.path("backups")
    if not root.is_dir() or root.is_symlink():
        return []
    records = []
    for path in sorted(root.glob(_BACKUP_GLOB)):
        if path.is_symlink() or not path.is_file():
            continue
        records.append(
            StorageRecord(
                "database_backup",
                "info",
                subject=path.name,
                detail=f"迁移前数据库备份，{path.stat().st_size} 字节。",
                root="backups",
                size_bytes=path.stat().st_size,
                file_count=1,
                data={"age_days": round(_age_days(path, moment), 1)},
            )
        )
    return records


def _database_file_record(roots: StorageRoots, moment: datetime) -> StorageRecord:
    path = roots.path("database")
    wal = roots.path("database_wal")
    wal_size = _file_size(wal) if wal.is_file() and not wal.is_symlink() else 0
    size = _file_size(path)
    return StorageRecord(
        "database",
        "ok",
        subject=_DATABASE,
        detail=f"{size} 字节；WAL {wal_size} 字节。",
        root="database",
        size_bytes=size,
        file_count=1,
        data={"wal_bytes": wal_size, "age_days": round(_age_days(path, moment), 1)},
    )


def _directory_health_records(data_dir: Path) -> list[StorageRecord]:
    records: list[StorageRecord] = []
    for current, dirnames, filenames in os.walk(data_dir, followlinks=False):
        directory = Path(current)
        links = list(dirnames) + list(filenames)
        for name in links:
            path = directory / name
            if path.is_symlink() and not path.exists():
                records.append(
                    StorageRecord(
                        "dangling_symlink",
                        "warning",
                        subject=path.relative_to(data_dir).as_posix(),
                        detail=f"链接目标不存在：{_link_target(path)}",
                    )
                )
        dirnames[:] = [name for name in dirnames if not (directory / name).is_symlink()]
        if directory != data_dir and _is_empty(directory):
            records.append(
                StorageRecord(
                    "empty_directory",
                    "warning",
                    subject=directory.relative_to(data_dir).as_posix(),
                    detail="空目录；确认没有旧数据引用后可以清理。",
                )
            )
    return records


def _measure(path: Path) -> tuple[int, int]:
    """Return ``(regular file count, bytes)`` without following symbolic links."""
    if path.is_symlink():
        return 0, 0
    if path.is_file():
        return 1, _file_size(path)
    if not path.is_dir():
        return 0, 0
    count = 0
    size = 0
    for current, dirnames, filenames in os.walk(path, followlinks=False):
        directory = Path(current)
        dirnames[:] = [name for name in dirnames if not (directory / name).is_symlink()]
        for name in filenames:
            target = directory / name
            if target.is_symlink():
                continue
            try:
                info = target.stat()
            except OSError:
                continue
            if stat.S_ISREG(info.st_mode):
                count += 1
                size += info.st_size
    return count, size


def _files(root: Path) -> list[Path]:
    paths: list[Path] = []
    for current, dirnames, filenames in os.walk(root, followlinks=False):
        directory = Path(current)
        dirnames[:] = [name for name in dirnames if not (directory / name).is_symlink()]
        for name in filenames:
            path = directory / name
            if not path.is_symlink() and path.is_file():
                paths.append(path)
    return paths


def _age_buckets(paths: Iterator[Path], moment: datetime) -> dict[str, int]:
    counts = {label: 0 for _days, label in AGE_BUCKETS}
    for path in paths:
        days = _age_days(path, moment)
        for limit, label in AGE_BUCKETS:
            if days <= limit:
                counts[label] += 1
                break
    return counts


def _age_days(path: Path, moment: datetime) -> float:
    try:
        modified = datetime.fromtimestamp(path.stat().st_mtime, UTC)
    except OSError:
        return 0.0
    return max(0.0, (moment - modified).total_seconds() / 86400)


def _active_runtime_revision(plugins: Path) -> str | None:
    """Read the marker the provider writes for its active runtime revision."""
    marker = plugins / _ACTIVE_RUNTIME
    if marker.is_symlink():
        return None
    try:
        value = marker.read_text(encoding="utf-8").strip()
    except OSError, UnicodeError:
        return None
    if not value or value in {".", ".."} or Path(value).name != value:
        return None
    return value


def _child_directories(root: Path) -> set[str]:
    if not root.is_dir() or root.is_symlink():
        return set()
    try:
        return {entry.name for entry in root.iterdir() if entry.is_dir() and not entry.is_symlink()}
    except OSError:
        return set()


def _covered(path: Path, registered: list[Path]) -> bool:
    return any(path == root or path.is_relative_to(root) for root in registered)


def _is_container(path: Path, registered: list[Path]) -> bool:
    return any(root.is_relative_to(path) and root != path for root in registered)


def _contained(root: Path, key: str) -> Path:
    relative = PurePosixPath(key)
    if not key or "\x00" in key or relative.is_absolute() or ".." in relative.parts:
        raise ValueError(key)
    target = root.joinpath(*relative.parts)
    if not target.resolve().is_relative_to(root.resolve()):
        raise ValueError(key)
    return target


def _normalise(path: str | Path) -> str:
    try:
        return str(Path(path).expanduser().resolve())
    except OSError:
        return str(path)


def _link_target(path: Path) -> str:
    try:
        return os.readlink(path)
    except OSError:
        return "?"


def _file_size(path: Path) -> int:
    try:
        if path.is_symlink() or not path.is_file():
            return 0
        return path.stat().st_size
    except OSError:
        return 0


def _file_measure(path: Path) -> tuple[int, int]:
    if path.is_symlink() or not path.is_file():
        return 0, 0
    return 1, _file_size(path)


def _is_empty(directory: Path) -> bool:
    try:
        return next(directory.iterdir(), None) is None
    except OSError:
        return False


def _entry_word(entry: Path) -> str:
    if entry.is_symlink():
        return "链接"
    return "目录" if entry.is_dir() else "文件"


def format_size(size: int) -> str:
    """Format bytes for the human-readable CLI table."""
    value = float(size)
    for unit in ("B", "KiB", "MiB", "GiB", "TiB"):
        if value < 1024 or unit == "TiB":
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1024
    return f"{value:.1f} TiB"

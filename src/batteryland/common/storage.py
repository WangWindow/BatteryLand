import hashlib
import json
import os
import tempfile
import threading
from collections import Counter, OrderedDict
from pathlib import Path, PurePosixPath
from typing import BinaryIO, cast
from uuid import uuid4

from batteryland.common.errors import DomainError
from batteryland.db.contracts import Record

type FingerprintKey = tuple[str, int, int, int, int, int]


def contained_path(root: Path, key: str) -> Path:
    """Resolve symlinks before enforcing a managed filesystem boundary."""
    if not key or "\x00" in key or Path(key).is_absolute():
        raise DomainError("invalid_input", "A relative resource key is required")
    resolved_root = root.resolve()
    target = (resolved_root / key).resolve()
    if not target.is_relative_to(resolved_root) or target == resolved_root:
        raise DomainError("invalid_input", "Resource reference escapes its allowed root")
    return target


def managed_directory_statistics(root: Path) -> tuple[int, int]:
    """Return ``(directory count, regular-file bytes)`` below a managed root.

    Symbolic links are counted as entries but never followed, so a workspace
    full of links to large battery files does not inflate its size.
    """
    if root.is_symlink() or not root.is_dir():
        return 0, 0
    count = 0
    size = 0
    try:
        entries = sorted(root.iterdir())
    except OSError:
        return 0, 0
    for entry in entries:
        if entry.name.startswith(".") or entry.is_symlink() or not entry.is_dir():
            continue
        count += 1
        for path in entry.rglob("*"):
            try:
                info = path.lstat()
            except OSError:
                continue
            if not path.is_symlink() and path.is_file():
                size += info.st_size
    return count, size


def experiment_directory(experiments_root: Path, identity: str) -> Path:
    """Return one experiment directory after validating its identity and containment."""
    if not identity or identity in {".", ".."} or Path(identity).name != identity:
        raise DomainError("invalid_input", "Experiment identity is invalid")
    root = experiments_root.resolve()
    directory = root / identity
    if directory.is_symlink() or not directory.resolve().is_relative_to(root):
        raise DomainError("invalid_input", "Experiment directory is unsafe")
    return directory


class LocalSourceFiles:
    def __init__(
        self,
        roots: dict[str, Path],
        *,
        fingerprint_cache_size: int = 4096,
        fingerprint_cache_path: Path | None = None,
    ) -> None:
        self.roots = roots
        self.fingerprint_cache_size = max(0, fingerprint_cache_size)
        self.fingerprint_cache_path = fingerprint_cache_path
        self._fingerprints: OrderedDict[FingerprintKey, str] = OrderedDict()
        self._fingerprint_lock = threading.Lock()
        self._load_fingerprints()

    def options(self) -> list[Record]:
        return [
            {
                "root_alias": alias,
                "display_name": root.name or alias,
                "availability": self.inspect(alias),
                "file_count": sum(item["importable"] for item in self._scan(alias)),
            }
            for alias, root in sorted(self.roots.items())
        ]

    def inspect(self, alias: str, relative_key: str | None = None) -> str:
        if alias not in self.roots:
            raise DomainError("invalid_input", "Unknown source root alias")
        root = self.roots[alias]
        target = contained_path(root, relative_key) if relative_key else root
        available = target.is_file() if relative_key else target.is_dir()
        return "available" if available and os.access(target, os.R_OK) else "missing"

    def fingerprint(self, alias: str, relative_key: str) -> str | None:
        """Return a SHA-256 digest for a readable managed file, without loading it whole."""
        root = self.roots.get(alias)
        if root is None:
            return None
        try:
            path = contained_path(root, relative_key)
            if not path.is_file() or not os.access(path, os.R_OK):
                return None
            with path.open("rb") as handle:
                before = os.fstat(handle.fileno())
                key = self._fingerprint_key(path, before)
                cached = self._cached_fingerprint(key)
                if cached is not None:
                    if self._fingerprint_key(path, os.fstat(handle.fileno())) != key:
                        return None
                    return cached
                digest = hashlib.sha256()
                while chunk := handle.read(1024 * 1024):
                    digest.update(chunk)
                after = os.fstat(handle.fileno())
            if self._fingerprint_key(path, after) != key:
                return None
            value = digest.hexdigest()
            self._store_fingerprint(key, value)
            return value
        except OSError, DomainError:
            return None

    def _cached_fingerprint(self, key: FingerprintKey) -> str | None:
        with self._fingerprint_lock:
            value = self._fingerprints.get(key)
            if value is not None:
                self._fingerprints.move_to_end(key)
            return value

    def _store_fingerprint(self, key: FingerprintKey, value: str) -> None:
        with self._fingerprint_lock:
            self._fingerprints[key] = value
            self._fingerprints.move_to_end(key)
            while len(self._fingerprints) > self.fingerprint_cache_size:
                self._fingerprints.popitem(last=False)

    def _load_fingerprints(self) -> None:
        if self.fingerprint_cache_path is None or self.fingerprint_cache_size == 0:
            return
        try:
            with self.fingerprint_cache_path.open(encoding="utf-8") as handle:
                payload = json.load(handle)
        except OSError, TypeError, ValueError, RecursionError:
            return
        if not isinstance(payload, dict) or payload.get("version") != 1:
            return
        entries = payload.get("fingerprints")
        if not isinstance(entries, list):
            return
        loaded: list[tuple[FingerprintKey, str]] = []
        for entry in entries:
            if not isinstance(entry, list) or len(entry) != 2:
                continue
            key = self._decode_fingerprint_key(entry[0])
            digest = entry[1]
            if key is None or not isinstance(digest, str) or not self._valid_digest(digest):
                continue
            loaded.append((key, digest))
        with self._fingerprint_lock:
            self._fingerprints.clear()
            for key, digest in loaded[-self.fingerprint_cache_size :]:
                self._fingerprints[key] = digest

    def flush_fingerprints(self) -> None:
        """Persist fingerprint cache entries atomically; failures are non-fatal."""
        if self.fingerprint_cache_path is None or self.fingerprint_cache_size == 0:
            return
        with self._fingerprint_lock:
            entries = [[list(key), digest] for key, digest in self._fingerprints.items()]
        if not entries:
            return
        temporary: Path | None = None
        try:
            self.fingerprint_cache_path.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.NamedTemporaryFile(
                mode="w",
                dir=self.fingerprint_cache_path.parent,
                prefix=f".{self.fingerprint_cache_path.name}.",
                delete=False,
                encoding="utf-8",
            ) as output:
                temporary = Path(output.name)
                json.dump(
                    {"version": 1, "fingerprints": entries},
                    output,
                    separators=(",", ":"),
                )
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, self.fingerprint_cache_path)
        except OSError, TypeError, ValueError:
            pass
        finally:
            if temporary is not None:
                try:
                    temporary.unlink(missing_ok=True)
                except OSError:
                    pass

    @staticmethod
    def _decode_fingerprint_key(value: object) -> FingerprintKey | None:
        if not isinstance(value, list) or len(value) != 6:
            return None
        path, *statistics = value
        if not isinstance(path, str) or any(type(item) is not int for item in statistics):
            return None
        return cast(FingerprintKey, (path, *statistics))

    @staticmethod
    def _valid_digest(value: str) -> bool:
        if len(value) != 64:
            return False
        try:
            bytes.fromhex(value)
        except ValueError:
            return False
        return True

    @staticmethod
    def _fingerprint_key(path: Path, stat: os.stat_result) -> FingerprintKey:
        return (
            str(path),
            stat.st_dev,
            stat.st_ino,
            stat.st_size,
            stat.st_mtime_ns,
            stat.st_ctime_ns,
        )

    def list_files(
        self, alias: str, q: str | None, page: int, page_size: int, group_prefix: str | None = None
    ) -> Record:
        if type(page) is not int or page < 1 or type(page_size) is not int or page_size < 1:
            raise DomainError("invalid_input", "File discovery pagination is invalid")
        candidates = self._scan(alias)
        if group_prefix is not None:
            candidates = [
                item
                for item in candidates
                if (
                    ""
                    if PurePosixPath(item["relative_key"]).parent.as_posix() == "."
                    else PurePosixPath(item["relative_key"]).parent.as_posix()
                )
                == group_prefix
            ]
            counts = Counter(item["file_name"] for item in candidates)
            for item in candidates:
                item["importable"] = counts[item["file_name"]] == 1
                item["reason"] = None if item["importable"] else "duplicate_file_name"
        query = q.strip().casefold() if q else ""
        matches = [
            item
            for item in candidates
            if not query
            or query in item["file_name"].casefold()
            or query in item["relative_key"].casefold()
        ]
        start = (page - 1) * page_size
        return {
            "items": matches[start : start + page_size],
            "total": len(matches),
            "page": page,
            "page_size": page_size,
        }

    def _scan(self, alias: str) -> list[Record]:
        if alias not in self.roots:
            raise DomainError("invalid_input", "Unknown source root alias")
        root = self.roots[alias].resolve()
        if not root.is_dir() or not os.access(root, os.R_OK):
            return []

        paths: list[Path] = []
        try:
            entries = sorted(root.iterdir(), key=lambda path: path.name.casefold())
            for entry in entries:
                if entry.name.startswith(".") or entry.is_symlink():
                    continue
                if entry.is_file() and entry.suffix.casefold() == ".pkl":
                    paths.append(entry)
                elif entry.is_dir():
                    try:
                        children = sorted(entry.iterdir(), key=lambda path: path.name.casefold())
                    except OSError:
                        continue
                    paths.extend(
                        child
                        for child in children
                        if not child.name.startswith(".")
                        and not child.is_symlink()
                        and child.is_file()
                        and child.suffix.casefold() == ".pkl"
                    )
        except OSError as exc:
            raise DomainError(
                "storage_corrupt", "Configured data directory cannot be scanned"
            ) from exc

        candidates: list[Record] = []
        for path in paths:
            try:
                resolved = path.resolve(strict=True)
                if not resolved.is_relative_to(root) or not os.access(resolved, os.R_OK):
                    continue
                stat = resolved.stat()
                relative_key = path.relative_to(root).as_posix()
                candidates.append(
                    {
                        "file_name": path.name,
                        "relative_key": relative_key,
                        "size_bytes": stat.st_size,
                        "modified_at_ns": stat.st_mtime_ns,
                        "importable": True,
                        "reason": None,
                    }
                )
            except OSError, ValueError:
                continue

        counts = Counter(item["file_name"] for item in candidates)
        for item in candidates:
            if counts[item["file_name"]] > 1:
                item["importable"] = False
                item["reason"] = "duplicate_file_name"
        return sorted(candidates, key=lambda item: item["relative_key"].casefold())


class ManagedArtifacts:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()

    def save(self, stream: BinaryIO, filename: str, limit: int) -> Record:
        if (
            not filename
            or "\x00" in filename
            or "/" in filename
            or "\\" in filename
            or filename in {".", ".."}
        ):
            raise DomainError("invalid_input", "Upload needs a plain file name")
        identity = str(uuid4())
        key = f"uploads/{identity}/{filename}"
        target = contained_path(self.root, key)
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary: Path | None = None
        digest = hashlib.sha256()
        size = 0
        try:
            with tempfile.NamedTemporaryFile(dir=target.parent, delete=False) as output:
                temporary = Path(output.name)
                while chunk := stream.read(65536):
                    size += len(chunk)
                    if size > limit:
                        raise DomainError(
                            "invalid_input", "Upload exceeds the configured size limit"
                        )
                    digest.update(chunk)
                    output.write(chunk)
                if not size:
                    raise DomainError("invalid_input", "Upload must not be empty")
                output.flush()
                os.fsync(output.fileno())
            os.link(temporary, target)
        finally:
            if temporary:
                temporary.unlink(missing_ok=True)
        return {
            "id": identity,
            "name": filename,
            "relative_key": key,
            "sha256": digest.hexdigest(),
            "size": size,
            "is_directory": False,
            "availability": "available",
        }

    def resolve(self, relative_key: str) -> Path:
        path = contained_path(self.root, relative_key)
        if not path.is_file():
            raise DomainError("not_found", "Artifact file is unavailable")
        return path

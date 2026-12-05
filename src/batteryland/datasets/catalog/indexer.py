"""Index fixed battery assets and their provider-owned training splits."""

import json
from collections import Counter
from pathlib import PurePosixPath

from batteryland.config import Settings
from batteryland.datasets.assets.service import ResourceService
from batteryland.datasets.splits.service import SplitService
from batteryland.db.contracts import Record, UnitOfWorkFactory


class FixedCatalogIndexer:
    def __init__(
        self,
        settings: Settings,
        resources: ResourceService,
        units: UnitOfWorkFactory,
        splits: SplitService,
    ) -> None:
        self.settings = settings
        self.resources = resources
        self.units = units
        self.splits = splits

    def index(self) -> None:
        with self.units() as unit:
            unit.catalog.start_scan()
        try:
            all_groups: dict[tuple[str, str], list[Record]] = {}
            root_availability: dict[str, bool] = {}
            file_count = 0
            for alias in sorted(self.settings.source_roots):
                root_availability[alias] = self.resources.files.inspect(alias) == "available"
                candidates: list[Record] = []
                page = 1
                while True:
                    batch = self.resources.files.list_files(alias, None, page, 100000)
                    candidates.extend(batch["items"])
                    if len(candidates) >= batch["total"] or not batch["items"]:
                        break
                    page += 1
                file_count += len(candidates)
                for item in candidates:
                    parent = PurePosixPath(item["relative_key"]).parent.as_posix()
                    prefix = "" if parent == "." else parent
                    all_groups.setdefault((alias, prefix), []).append(item)
                if not candidates and root_availability[alias]:
                    all_groups.setdefault((alias, ""), [])

            indexed_sources: list[str] = []
            with self.units() as unit:
                existing = {
                    (item["root_alias"], item["group_prefix"]): item
                    for item in unit.resources.list_sources(1, 10000)["items"]
                    if item["root_alias"] in self.settings.source_roots
                }
                # Retain empty/missing physical folders so saved datasets keep stable IDs.
                for key in existing:
                    all_groups.setdefault(key, [])

                names = Counter(prefix or alias for alias, prefix in all_groups)
                for (alias, prefix), candidates in sorted(all_groups.items()):
                    name = prefix or alias
                    if names[name] > 1:
                        name = f"{alias}/{name}"
                    source = existing.get((alias, prefix))
                    if source is None:
                        source = unit.resources.add_source(
                            name,
                            alias,
                            "available" if root_availability[alias] else "missing",
                            prefix,
                        )
                    elif source["name"] != name:
                        # The configured root plus folder path is the stable identity.
                        unit.resources.rename_source(source["id"], name)
                    indexed_sources.append(source["id"])
                    entries = [
                        {
                            "file_name": item["file_name"],
                            "relative_key": item["relative_key"],
                            "size_bytes": item["size_bytes"],
                            "modified_at_ns": item["modified_at_ns"],
                        }
                        for item in candidates
                    ]
                    group_path = self.settings.source_roots[alias] / prefix
                    group_available = root_availability[alias] and group_path.is_dir()
                    unit.resources.sync_catalog_source(
                        source["id"], root_available=group_available, batteries=entries
                    )

            root_file_names: dict[str, set[str]] = {
                alias: set() for alias in self.settings.source_roots
            }
            for (alias, _prefix), candidates in all_groups.items():
                root_file_names[alias].update(item["file_name"] for item in candidates)
            manifests = self._provider_split_manifests(root_file_names)
            if manifests is not None:
                self.splits.sync_provider_manifests(manifests)
            with self.units() as unit:
                unit.catalog.complete_scan(file_count, len(indexed_sources))
            flush_fingerprints = getattr(self.resources.files, "flush_fingerprints", None)
            if flush_fingerprints is not None:
                flush_fingerprints()
        except Exception as exc:
            with self.units() as unit:
                unit.catalog.fail_scan(f"{type(exc).__name__}: {exc}")
            raise

    def _provider_split_manifests(
        self, root_file_names: dict[str, set[str]]
    ) -> list[Record] | None:
        """Return provider splits that overlap a configured root's scanned files.

        A manifest is registered for every configured root in which at least one
        of its member file names exists at the scanned level (any folder below
        that root).  Readiness is unchanged: a partially present dataset is
        listed, marked not ready, and reports its missing members.  A root with
        none of a manifest's members gets no split for it.  This replaces the
        old check for a root literally named ``BatteryLife_Processed``.  When
        only one root matches a manifest, the provider manifest path remains the
        stable ``source_ref``; multiple matching roots get root-qualified
        references so their built-in splits stay independent.
        """
        split_folder = self.settings.provider_root / "datasets/batteryLife/data_split"
        if not split_folder.is_dir():
            return None
        manifests: list[Record] = []
        for path in sorted(split_folder.glob("*.json")):
            content = path.read_bytes()
            payload = json.loads(content)
            if not isinstance(payload, dict):
                raise ValueError(f"{path}: split manifest must be an object")
            members: set[str] = set()
            for partition in ("train", "val", "test"):
                values = payload.get(partition)
                if not isinstance(values, list) or any(
                    not isinstance(item, str) for item in values
                ):
                    raise ValueError(
                        f"{path}: split manifest requires plain name lists for train, val and test"
                    )
                members.update(values)
            relative = path.relative_to(self.settings.provider_root)
            aliases = sorted(alias for alias, names in root_file_names.items() if members & names)
            scoped = len(aliases) > 1
            for alias in aliases:
                manifests.append(
                    {
                        "source_ref": (
                            f"{alias}/{relative.as_posix()}" if scoped else relative.as_posix()
                        ),
                        "content": content,
                        "root_alias": alias,
                    }
                )
        return manifests

    def status(self) -> Record:
        with self.units() as unit:
            return unit.catalog.status()

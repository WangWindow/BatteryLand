"""The container asks the provider to prune after start, with host-owned revisions."""

from pathlib import Path

import pytest

from batteryland.app.config import Settings
from batteryland.app.container import Container
from batteryland.datasets.batteries.service import AnalysisService
from batteryland.scheduler.core import RuntimeLease
from tests.app_support import open_database
from tests.providers.fake_provider import FakeProvider


def add_validated_input(units, identity: str, provider_commit: str) -> None:
    with units() as unit:
        document = unit.documents.publish(
            "experiment_draft",
            identity,
            1,
            {"native_config": {}, "bindings": {}},
        )
        unit.experiments.add(
            identity,
            {"name": identity, "kind": "train"},
            document.id,
            {
                "split_document_id": None,
                "federated_split_id": None,
                "source_split_document_id": None,
                "target_split_document_id": None,
                "checkpoint_id": None,
            },
            {
                "source_id": None,
                "split_id": None,
                "model_type": None,
                "task_type": None,
                "requested_device": None,
                "source_domain": None,
                "target_domain": None,
            },
        )
        unit.validated_inputs.add(
            identity,
            1,
            {
                "config_text": "",
                "split_text": "",
                "split_id": None,
                "split_version": None,
                "federated_split_id": None,
                "config_sha256": "a" * 64,
                "split_sha256": "b" * 64,
                "config": {},
                "split": {"dataset": "demo", "train": [], "val": [], "test": []},
                "receipt": {},
                "provider_commit": provider_commit,
                "checkpoint_bundle_id": None,
            },
        )


def test_container_prunes_runtime_after_start_with_referenced_commits(
    tmp_path: Path, monkeypatch
) -> None:
    source = tmp_path / "source"
    source.mkdir()
    settings = Settings(
        data_dir=tmp_path / "var",
        source_roots={"demo": source},
        provider="tests.providers.fake_provider:create_provider",
        validation_secret="container-prune-secret",
        training_python=tmp_path / "missing-training-python",
        auto_index_catalog=False,
    )
    database = open_database(settings.data_dir / "platform.sqlite")
    try:
        add_validated_input(database.unit_of_work, "one", "rev-a")
        add_validated_input(database.unit_of_work, "two", "rev-b")
        add_validated_input(database.unit_of_work, "three", "rev-a")
    finally:
        database.engine.dispose()

    events: list[object] = []
    original_start = FakeProvider.start

    def start(self) -> None:
        events.append("start")
        original_start(self)

    def prune_runtime(self, keep: set[str]) -> list[str]:
        events.append(("prune", set(keep)))
        return ["old-revision"]

    monkeypatch.setattr(FakeProvider, "start", start)
    monkeypatch.setattr(FakeProvider, "prune_runtime", prune_runtime)

    container = Container(settings)
    try:
        assert events == ["start", ("prune", {"rev-a", "rev-b"})]
    finally:
        container.close()


def test_container_composes_domains_in_dependency_order(tmp_path: Path, monkeypatch) -> None:
    source = tmp_path / "source"
    source.mkdir()
    settings = Settings(
        data_dir=tmp_path / "var",
        source_roots={"demo": source},
        provider="tests.providers.fake_provider:create_provider",
        validation_secret="container-compose-secret",
        training_python=tmp_path / "missing-training-python",
        auto_index_catalog=False,
    )
    order = [
        "_compose_core",
        "_compose_data",
        "_compose_analysis",
        "_compose_experiments",
        "_compose_scheduler",
    ]
    calls: list[str] = []
    for name in order:
        original = getattr(Container, name)

        def recorded(self, *args, _original=original, _name=name, **kwargs):
            calls.append(_name)
            return _original(self, *args, **kwargs)

        monkeypatch.setattr(Container, name, recorded)

    container = Container(settings)
    try:
        assert calls == order
        assert container.training_runs.federated_splits is container.federated_splits
        assert container.validated_experiments.federated_splits is container.federated_splits
    finally:
        container.close()


def test_container_releases_acquired_resources_when_composition_fails(
    tmp_path: Path, monkeypatch
) -> None:
    source = tmp_path / "source"
    source.mkdir()
    settings = Settings(
        data_dir=tmp_path / "var",
        source_roots={"demo": source},
        provider="tests.providers.fake_provider:create_provider",
        validation_secret="container-failure-secret",
        training_python=tmp_path / "missing-training-python",
        auto_index_catalog=False,
    )
    planted = settings.data_dir / "exports" / ".work" / "preexisting.txt"
    planted.parent.mkdir(parents=True)
    planted.write_text("keep")

    events: list[str] = []
    started: list[AnalysisService] = []
    original_start = AnalysisService.start
    original_close = AnalysisService.close

    def start(self) -> None:
        original_start(self)
        started.append(self)
        events.append("analysis-start")

    def close(self) -> None:
        events.append("analysis-close")
        original_close(self)

    def provider_close(self) -> None:
        events.append("provider-close")
        self._started = False

    def fail_scheduler(self) -> None:
        raise RuntimeError("scheduler composition failed")

    monkeypatch.setattr(AnalysisService, "start", start)
    monkeypatch.setattr(AnalysisService, "close", close)
    monkeypatch.setattr(FakeProvider, "close", provider_close)
    monkeypatch.setattr(Container, "_compose_scheduler", fail_scheduler)

    with pytest.raises(RuntimeError, match="scheduler composition failed"):
        Container(settings)

    assert events == ["analysis-start", "analysis-close", "provider-close"]
    assert started[0].queue.stopping is True
    assert not any(thread.is_alive() for thread in started[0].queue._threads)
    assert planted.read_text() == "keep"
    # The lease is released, so a retry can own the same data directory.
    RuntimeLease(settings.data_dir).close()


def close_settings(tmp_path: Path, secret: str) -> Settings:
    source = tmp_path / "source"
    source.mkdir()
    return Settings(
        data_dir=tmp_path / "var",
        source_roots={"demo": source},
        provider="tests.providers.fake_provider:create_provider",
        validation_secret=secret,
        training_python=tmp_path / "missing-training-python",
        auto_index_catalog=False,
    )


def test_close_stops_analysis_cleans_work_and_releases_lease(tmp_path: Path) -> None:
    settings = close_settings(tmp_path, "container-close-secret")
    planted = settings.data_dir / "exports" / ".work" / "leftover.txt"
    planted.parent.mkdir(parents=True)
    planted.write_text("temporary")

    container = Container(settings)
    analysis = container.battery_analysis
    container.close()

    assert analysis.queue.stopping is True
    assert not any(thread.is_alive() for thread in analysis.queue._threads)
    assert not planted.exists()
    RuntimeLease(settings.data_dir).close()


def test_close_continues_after_provider_failure(tmp_path: Path, monkeypatch) -> None:
    settings = close_settings(tmp_path, "container-close-failure-secret")
    planted = settings.data_dir / "exports" / ".work" / "leftover.txt"
    planted.parent.mkdir(parents=True)
    planted.write_text("temporary")

    def fail_close(self) -> None:
        raise RuntimeError("provider close failed")

    monkeypatch.setattr(FakeProvider, "close", fail_close)

    container = Container(settings)
    analysis = container.battery_analysis
    with pytest.raises(RuntimeError, match="provider close failed"):
        container.close()

    assert analysis.queue.stopping is True
    assert not any(thread.is_alive() for thread in analysis.queue._threads)
    assert not planted.exists()
    RuntimeLease(settings.data_dir).close()

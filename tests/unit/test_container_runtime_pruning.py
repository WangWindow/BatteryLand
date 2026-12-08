"""The container asks the provider to prune after start, with host-owned revisions."""

from pathlib import Path

from batteryland.config import Settings
from batteryland.container import Container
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
        "_compose_experiments",
        "_compose_analysis",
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
    finally:
        container.close()

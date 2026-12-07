"""A shared workspace is named by roots, label content and split identity."""

from pathlib import Path

from batteryland.experiments.training.workspaces import workspace_fingerprint


def labels(root: Path, name: str = "CALCE_labels.json", value: str = '{"a.pkl": 22}') -> Path:
    root.mkdir(parents=True, exist_ok=True)
    (root / name).write_text(value, encoding="utf-8")
    return root


def inputs(root: Path) -> dict:
    first = root / "first"
    second = root / "second"
    first.mkdir(exist_ok=True)
    second.mkdir(exist_ok=True)
    return {
        "roots": {"demo": first, "other": second},
        "metadata": {
            "demo": {"labels": str(labels(root / "labels")), "seen_unseen": None},
            "other": {"labels": None, "seen_unseen": None},
        },
        "split_identity": {
            "split_id": "split-1",
            "split_version": 1,
            "provider_split_sha256": "a" * 64,
        },
        "provider_revision": "rev-1",
    }


def digest(values: dict) -> str:
    return workspace_fingerprint(**values)


def test_same_inputs_share_one_fingerprint(tmp_path: Path):
    values = inputs(tmp_path)

    assert digest(values) == digest(inputs(tmp_path))


def test_root_content_change_is_not_in_the_fingerprint_but_label_change_is(tmp_path: Path):
    values = inputs(tmp_path)
    baseline = digest(values)
    # The roots themselves are identified by path; battery content is covered
    # by the split document, not by walking every data file.
    (values["roots"]["demo"] / "a.pkl").write_bytes(b"new")
    assert digest(values) == baseline

    labels(values["roots"]["demo"].parent / "labels", value='{"a.pkl": 23}')
    assert digest(values) != baseline


def test_split_identity_and_provider_revision_matter(tmp_path: Path):
    values = inputs(tmp_path)
    baseline = digest(values)
    values["split_identity"]["split_version"] = 2
    assert digest(values) != baseline

    values = inputs(tmp_path)
    values["provider_revision"] = "rev-2"
    assert digest(values) != baseline


def test_root_alias_and_resolved_path_both_matter(tmp_path: Path):
    values = inputs(tmp_path)
    baseline = digest(values)
    values["roots"]["renamed"] = values["roots"].pop("demo")
    values["metadata"]["renamed"] = values["metadata"].pop("demo")
    assert digest(values) != baseline

    values = inputs(tmp_path)
    moved = values["roots"].pop("demo")
    other = tmp_path / "moved"
    moved.rename(other)
    values["roots"]["demo"] = other
    assert digest(values) != baseline

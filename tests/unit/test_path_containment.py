"""Path containment accepts the root and descendants, and follows symlinks."""

from batteryland.common.storage import require_within


def test_require_within_accepts_the_root_itself(tmp_path):
    root = tmp_path / "root"
    root.mkdir()

    assert require_within(root, root)


def test_require_within_accepts_a_descendant(tmp_path):
    root = tmp_path / "root"
    nested = root / "nested"
    nested.mkdir(parents=True)
    target = nested / "battery.pkl"
    target.write_bytes(b"cell")

    assert require_within(target, root)


def test_require_within_rejects_an_outside_path(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()

    assert not require_within(outside / "battery.pkl", root)


def test_require_within_rejects_a_symlink_that_escapes_the_root(tmp_path):
    root = tmp_path / "root"
    root.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "battery.pkl").write_bytes(b"cell")
    (root / "escape").symlink_to(outside, target_is_directory=True)

    assert not require_within(root / "escape" / "battery.pkl", root)

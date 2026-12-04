import hashlib
import json
from pathlib import Path

from batteryland.common.storage import LocalSourceFiles


def test_persistent_fingerprints_are_reused_without_rehashing(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "assets"
    root.mkdir()
    (root / "cell.pkl").write_bytes(b"cell")
    cache = root / "cache" / "fingerprints.json"

    first = LocalSourceFiles({"demo": root}, fingerprint_cache_path=cache)
    digest = first.fingerprint("demo", "cell.pkl")
    assert digest == hashlib.sha256(b"cell").hexdigest()
    first.flush_fingerprints()
    assert cache.is_file()

    calls = 0
    original = hashlib.sha256

    def tracked(*args, **kwargs):
        nonlocal calls
        calls += 1
        return original(*args, **kwargs)

    monkeypatch.setattr("batteryland.common.storage.hashlib.sha256", tracked)
    second = LocalSourceFiles({"demo": root}, fingerprint_cache_path=cache)
    assert second.fingerprint("demo", "cell.pkl") == digest
    assert calls == 0


def test_persistent_fingerprints_expire_after_an_edit(tmp_path: Path) -> None:
    root = tmp_path / "assets"
    root.mkdir()
    path = root / "cell.pkl"
    path.write_bytes(b"first bytes")
    cache = root / "cache" / "fingerprints.json"

    first = LocalSourceFiles({"demo": root}, fingerprint_cache_path=cache)
    old_digest = first.fingerprint("demo", "cell.pkl")
    first.flush_fingerprints()

    path.write_bytes(b"changed bytes")
    second = LocalSourceFiles({"demo": root}, fingerprint_cache_path=cache)
    new_digest = second.fingerprint("demo", "cell.pkl")

    assert new_digest == hashlib.sha256(b"changed bytes").hexdigest()
    assert new_digest != old_digest


def test_persistent_fingerprint_sidecar_stays_bounded(tmp_path: Path) -> None:
    root = tmp_path / "assets"
    root.mkdir()
    for name in ("a.pkl", "b.pkl"):
        (root / name).write_bytes(name.encode())
    cache = root / "cache" / "fingerprints.json"

    files = LocalSourceFiles({"demo": root}, fingerprint_cache_size=1, fingerprint_cache_path=cache)
    files.fingerprint("demo", "a.pkl")
    files.fingerprint("demo", "b.pkl")
    files.flush_fingerprints()

    assert len(json.loads(cache.read_text(encoding="utf-8"))["fingerprints"]) == 1


def test_corrupt_or_unwritable_fingerprint_cache_degrades_gracefully(tmp_path: Path) -> None:
    root = tmp_path / "assets"
    root.mkdir()
    (root / "cell.pkl").write_bytes(b"cell")
    cache = root / "cache" / "fingerprints.json"
    cache.parent.mkdir()
    cache.write_text("{not valid json", encoding="utf-8")

    files = LocalSourceFiles({"demo": root}, fingerprint_cache_path=cache)
    digest = files.fingerprint("demo", "cell.pkl")
    assert digest == hashlib.sha256(b"cell").hexdigest()
    files.flush_fingerprints()
    assert json.loads(cache.read_text(encoding="utf-8"))["version"] == 1

    blocked = tmp_path / "blocked"
    blocked.write_text("not a directory", encoding="utf-8")
    unwritable = LocalSourceFiles(
        {"demo": root}, fingerprint_cache_path=blocked / "fingerprints.json"
    )
    assert unwritable.fingerprint("demo", "cell.pkl") == digest
    unwritable.flush_fingerprints()

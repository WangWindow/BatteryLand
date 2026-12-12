from tests.support import load_packaged_export_service

_SERVICE = load_packaged_export_service()
export_digest = _SERVICE.export_digest


def base_source() -> dict[str, str]:
    return {
        "config_sha256": "config",
        "split_sha256": "split",
        "weights_sha256": "weights",
        "scaler_sha256": "label-scaler",
        "life_class_scaler_sha256": "life-class-scaler",
    }


def test_export_digest_is_stable_for_identical_content() -> None:
    assert export_digest(base_source()) == export_digest(base_source())


def test_export_digest_keeps_legacy_material_unchanged() -> None:
    # Pinned so moving the exporter into a bundle cannot silently change cache
    # names already present in users' export directories.
    assert export_digest(base_source()) == "6b211da533"


def test_export_digest_changes_when_config_or_either_scaler_changes() -> None:
    digest = export_digest(base_source())
    for key in ("config_sha256", "split_sha256", "scaler_sha256", "life_class_scaler_sha256"):
        changed = base_source()
        changed[key] = "different"
        assert export_digest(changed) != digest, key


def test_export_digest_covers_the_original_document_when_present() -> None:
    legacy = export_digest(base_source())
    with_document = export_digest(base_source() | {"document_sha256": "a" * 64})
    with_other_document = export_digest(base_source() | {"document_sha256": "b" * 64})

    assert with_document != legacy
    assert with_document != with_other_document

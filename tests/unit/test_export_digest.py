from batteryland.experiments.artifacts.export.service import export_digest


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


def test_export_digest_stays_byte_identical_to_the_legacy_formula() -> None:
    # Pinned so moving the exporter into a bundle cannot silently change cache
    # names already present in users' export directories.
    assert export_digest(base_source()) == "6b211da533"


def test_export_digest_changes_when_config_or_either_scaler_changes() -> None:
    digest = export_digest(base_source())
    for key in ("config_sha256", "split_sha256", "scaler_sha256", "life_class_scaler_sha256"):
        changed = base_source()
        changed[key] = "different"
        assert export_digest(changed) != digest, key

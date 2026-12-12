import pytest
import yaml

from batteryland.common.errors import DomainError
from tests.support import load_packaged_export_service

_SERVICE = load_packaged_export_service()
archive_configuration = _SERVICE.archive_configuration

NATIVE = {
    "mate": {"device": "auto"},
    "datafactory": {"type": "BatteryLifeDatasetFactory", "params": {"dataset": "demo"}},
}


def test_legacy_configuration_keeps_its_exact_bytes() -> None:
    config_text = yaml.safe_dump(NATIVE, allow_unicode=True, sort_keys=False)

    archived, document = archive_configuration(config_text, NATIVE)

    assert archived == config_text
    assert document is None


def test_envelope_configuration_archives_native_yaml_and_the_original_document() -> None:
    config_text = yaml.safe_dump(
        {
            "batteryland": {
                "name": "listed",
                "split": {"id": "split-1", "version": 2},
            },
            **NATIVE,
        },
        allow_unicode=True,
        sort_keys=False,
    )

    archived, document = archive_configuration(config_text, NATIVE)

    assert document == config_text
    assert yaml.safe_load(archived) == NATIVE
    assert "batteryland" not in archived


def test_malformed_text_is_not_treated_as_legacy() -> None:
    with pytest.raises(DomainError):
        archive_configuration("not: [a valid\n", NATIVE)


def test_invalid_envelope_is_not_treated_as_legacy() -> None:
    config_text = yaml.safe_dump(
        {"batteryland": {"name": "listed"}, **NATIVE},
        allow_unicode=True,
        sort_keys=False,
    )

    with pytest.raises(DomainError):
        archive_configuration(config_text, NATIVE)

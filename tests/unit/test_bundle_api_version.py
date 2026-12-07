import pytest

from batteryland.bundles.api_version import (
    HOST_API_VERSION,
    compare,
    is_strict_semver,
    parse_version,
    version_matches,
)


@pytest.mark.parametrize(
    ("version", "expression", "expected"),
    [
        (HOST_API_VERSION, ">=1.0 <2.0", True),
        ("1.0.1", ">=1.0 <2.0", True),
        ("2.0.0", ">=1.0 <2.0", False),
        ("1.0.0", ">1.0.0", False),
        ("1.0.1", ">1.0.0", True),
        ("1.0.0", "<=1.0.0", True),
        ("1.0.1", "<=1.0.0", False),
        ("1.0.0", "!=1.0.0", False),
        ("1.0.1", "!=1.0.0", True),
        ("1.0.0", "=1.0", True),
        ("1.0.0", "==1.0.0", True),
        ("1.0.0", ">=1.0 || >=2.0", True),
        ("2.1.0", ">=1.0 || >=2.0", True),
        ("1.2.9", "~1.2.3", True),
        ("1.3.0", "~1.2.3", False),
        ("1.2.0", "~1.2", True),
        ("1.3.0", "~1.2", False),
        ("1.9.0", "~1", True),
        ("2.0.0", "~1", False),
        ("1.9.0", "^1.2.3", True),
        ("2.0.0", "^1.2.3", False),
        ("0.2.9", "^0.2.3", True),
        ("0.3.0", "^0.2.3", False),
        ("0.0.3", "^0.0.3", True),
        ("0.0.4", "^0.0.3", False),
        ("1.0.0", "1.0.0", True),
        ("1.0.0-beta.2", "<1.0.0", True),
        ("1.0.0-beta.2", ">=1.0.0-beta.1 <1.0.0", True),
        ("1.0.0-beta.2", ">=1.0.0-beta.3", False),
    ],
)
def test_version_matches(version: str, expression: str, expected: bool) -> None:
    assert version_matches(version, expression) is expected


def test_semver_precedence_and_validation() -> None:
    assert compare(parse_version("1.0.0"), parse_version("1.0.0-beta")) == 1
    assert compare(parse_version("1.0.0-beta.2"), parse_version("1.0.0-beta.10")) == -1
    assert compare(parse_version("1.0.0-beta"), parse_version("1.0.0-beta.1")) == -1
    assert is_strict_semver("1.2.3-rc.1+build.5") is True
    assert is_strict_semver("1.2") is False
    assert is_strict_semver("v1.2.3") is False


@pytest.mark.parametrize(
    "expression",
    ["", ">=1.x", ">=1.0.0 <", "not-a-range", "=>1.0.0", ">=1.0.0 ||"],
)
def test_invalid_ranges_raise_value_error(expression: str) -> None:
    with pytest.raises(ValueError):
        version_matches("1.0.0", expression)

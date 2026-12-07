"""Host API version and the small semver matcher used by bundle manifests.

The matcher intentionally covers only the comparison forms the frozen manifest
uses: ``>=``, ``>``, ``<=``, ``<``, ``==``, ``!=``, ``=``, ``~`` and ``^``,
combined with spaces (all must hold) and ``||`` (any alternative may hold).
Semantic-version precedence follows semver.org, including prerelease ordering.
"""

from __future__ import annotations

import re
from dataclasses import dataclass

HOST_API_VERSION = "1.0.0"

_SEMVER = re.compile(
    r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)"
    r"(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?"
    r"(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$"
)
_PARTIAL = re.compile(r"^(0|[1-9]\d*)(?:\.(0|[1-9]\d*)(?:\.(0|[1-9]\d*))?)?$")
_COMPARATOR = re.compile(r"^(>=|<=|>|<|==|!=|=|~|\^)?(.*)$")
_OPERATORS = frozenset({">=", ">", "<=", "<", "==", "!=", "=", "~", "^"})


@dataclass(frozen=True)
class Version:
    """A parsed semantic version; build metadata does not affect precedence."""

    major: int
    minor: int
    patch: int
    prerelease: tuple[str, ...] = ()

    @property
    def core(self) -> tuple[int, int, int]:
        return self.major, self.minor, self.patch


def parse_version(text: str) -> Version:
    """Parse a strict semver string or raise ``ValueError`` with a Chinese message."""
    match = _SEMVER.fullmatch(text.strip())
    if match is None:
        raise ValueError(f"不是严格的语义化版本：{text}")
    prerelease = tuple(match.group(4).split(".")) if match.group(4) else ()
    return Version(int(match.group(1)), int(match.group(2)), int(match.group(3)), prerelease)


def is_strict_semver(text: str) -> bool:
    try:
        parse_version(text)
    except ValueError:
        return False
    return True


def _parse_partial(text: str) -> tuple[int, int, int, int]:
    """Return the core version and how many numeric components were written."""
    match = _PARTIAL.fullmatch(text.strip())
    if match is None:
        raise ValueError(f"版本范围中的版本无效：{text}")
    values = [int(value) for value in match.groups() if value is not None]
    while len(values) < 3:
        values.append(0)
    return values[0], values[1], values[2], len(match.groups()) - match.groups().count(None)


def compare(left: Version, right: Version) -> int:
    """Return -1, 0 or 1 using semantic-version precedence."""
    if left.core != right.core:
        return -1 if left.core < right.core else 1
    if not left.prerelease and not right.prerelease:
        return 0
    if not left.prerelease:
        return 1
    if not right.prerelease:
        return -1
    for a, b in zip(left.prerelease, right.prerelease, strict=False):
        if a == b:
            continue
        a_numeric, b_numeric = a.isdigit(), b.isdigit()
        if a_numeric and b_numeric:
            return -1 if int(a) < int(b) else 1
        if a_numeric != b_numeric:
            return -1 if a_numeric else 1
        return -1 if a < b else 1
    if len(left.prerelease) == len(right.prerelease):
        return 0
    return -1 if len(left.prerelease) < len(right.prerelease) else 1


def _upper_for_caret(parts: tuple[int, int, int, int]) -> Version:
    major, minor, patch, written = parts
    if major > 0:
        return Version(major + 1, 0, 0)
    if minor > 0:
        return Version(0, minor + 1, 0)
    if written <= 1:
        return Version(1, 0, 0)
    if written == 2:
        return Version(0, 1, 0)
    if patch > 0:
        return Version(0, 0, patch + 1)
    return Version(0, 0, 1)


def _upper_for_tilde(parts: tuple[int, int, int, int]) -> Version:
    major, minor, _, written = parts
    if written <= 1:
        return Version(major + 1, 0, 0)
    return Version(major, minor + 1, 0)


def _range_version(text: str) -> Version:
    """Parse a full or partial version used on one side of a comparator."""
    try:
        return parse_version(text)
    except ValueError:
        major, minor, patch, _ = _parse_partial(text)
        return Version(major, minor, patch)


def _expand(token: str) -> list[tuple[str, Version]]:
    match = _COMPARATOR.fullmatch(token)
    if match is None or not match.group(2):
        raise ValueError(f"版本范围无效：{token}")
    operator = match.group(1) or "=="
    value = match.group(2).strip()
    if operator in {"~", "^"}:
        parsed = _parse_partial(value)
        lower = Version(parsed[0], parsed[1], parsed[2])
        upper = _upper_for_caret(parsed) if operator == "^" else _upper_for_tilde(parsed)
        return [(">=", lower), ("<", upper)]
    if operator in {"=", "==", "!="}:
        return [(operator, _range_version(value))]
    if operator not in _OPERATORS:
        raise ValueError(f"版本范围无效：{token}")
    return [(operator, _range_version(value))]


def parse_range(expression: str) -> list[list[tuple[str, Version]]]:
    """Parse an OR of space-separated AND comparators."""
    if not expression.strip():
        raise ValueError("版本范围不能为空")
    alternatives: list[list[tuple[str, Version]]] = []
    for alternative in expression.split("||"):
        tokens = alternative.split()
        if not tokens:
            raise ValueError(f"版本范围无效：{expression}")
        alternatives.append([item for token in tokens for item in _expand(token)])
    return alternatives


def validate_range(expression: str) -> None:
    """Raise ``ValueError`` when the range expression cannot be parsed."""
    parse_range(expression)


def _holds(candidate: Version, operator: str, expected: Version) -> bool:
    order = compare(candidate, expected)
    if operator == ">=":
        return order >= 0
    if operator == ">":
        return order > 0
    if operator == "<=":
        return order <= 0
    if operator == "<":
        return order < 0
    if operator in {"=", "=="}:
        return order == 0
    if operator == "!=":
        return order != 0
    raise ValueError(f"版本范围运算符无效：{operator}")


def version_matches(version: str, expression: str) -> bool:
    """Return whether ``version`` satisfies the range ``expression``."""
    candidate = parse_version(version)
    return any(
        all(_holds(candidate, operator, expected) for operator, expected in alternative)
        for alternative in parse_range(expression)
    )

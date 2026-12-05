from pathlib import Path

import pytest

from batteryland.env_file import (
    EnvFileError,
    ensure_env_file,
    load_env_file,
    parse_env_text,
)


def test_parse_is_literal_and_supports_comments_and_quotes() -> None:
    values = parse_env_text(
        "\n".join(
            [
                "# comment",
                "",
                "PLAIN=value",
                "SPACED = value with spaces ",
                "SINGLE='one two'",
                'DOUBLE="three four"',
                "EXEC=$(touch sentinel)",
                "HASH=value#not-a-comment",
            ]
        )
    )

    assert values == {
        "PLAIN": "value",
        "SPACED": "value with spaces",
        "SINGLE": "one two",
        "DOUBLE": "three four",
        "EXEC": "$(touch sentinel)",
        "HASH": "value#not-a-comment",
    }


@pytest.mark.parametrize(
    "text",
    [
        "MISSING_EQUALS",
        "1BAD=value",
        "BAD-NAME=value",
    ],
)
def test_parse_rejects_malformed_lines(text: str, tmp_path: Path) -> None:
    with pytest.raises(EnvFileError):
        parse_env_text(text, source=tmp_path / ".env")


def test_load_missing_file_returns_empty(tmp_path: Path) -> None:
    assert load_env_file(tmp_path / "absent.env") == {}


def test_ensure_env_file_creates_once_and_keeps_existing(tmp_path: Path) -> None:
    example = tmp_path / ".env.example"
    example.write_text("# example\nBATTERYLAND_DATA_DIR=var\n")
    destination = tmp_path / ".env"

    assert ensure_env_file(destination, example=example) is True
    assert destination.read_text() == example.read_text()
    destination.write_text("BATTERYLAND_DATA_DIR=custom\n")
    assert ensure_env_file(destination, example=example) is False
    assert destination.read_text() == "BATTERYLAND_DATA_DIR=custom\n"


def test_ensure_env_file_rejects_a_broken_example(tmp_path: Path) -> None:
    example = tmp_path / ".env.example"
    example.write_text("NOT AN ASSIGNMENT\n")
    with pytest.raises(EnvFileError):
        ensure_env_file(tmp_path / ".env", example=example)
    assert not (tmp_path / ".env").exists()

"""Read and create ``KEY=VALUE`` environment files without a shell.

The file format is deliberately small: one assignment per line, ``#`` starts a
comment line, surrounding single or double quotes are removed, and nothing is
expanded or executed. ``scripts/run.sh`` and :meth:`batteryland.config.Settings.from_env`
both use this module so the two entry points cannot drift.
"""

from __future__ import annotations

import os
import re
import sys
from collections.abc import Iterator, Mapping
from pathlib import Path

DEFAULT_ENV_FILENAME = ".env"
DEFAULT_EXAMPLE_FILENAME = ".env.example"
ENV_FILE_VARIABLE = "BATTERYLAND_ENV_FILE"
_KEY = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")


class EnvFileError(ValueError):
    """An environment file is not in the supported ``KEY=VALUE`` format."""


def project_root() -> Path:
    """Return the checkout root that contains ``src/batteryland``."""
    return Path(__file__).resolve().parents[2]


def env_file_path() -> Path:
    """Return ``BATTERYLAND_ENV_FILE`` or the checkout root ``.env``."""
    configured = os.environ.get(ENV_FILE_VARIABLE)
    if configured is not None and configured.strip() != "":
        return Path(os.path.abspath(os.path.expanduser(configured)))
    return project_root() / DEFAULT_ENV_FILENAME


def parse_env_text(text: str, *, source: Path | str = "<environment>") -> dict[str, str]:
    """Parse ``KEY=VALUE`` lines literally, raising on malformed assignments."""
    values: dict[str, str] = {}
    for number, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if "=" not in line:
            raise EnvFileError(f"{source}:{number}: expected KEY=VALUE")
        key, value = line.split("=", 1)
        key = key.strip()
        if not _KEY.fullmatch(key):
            raise EnvFileError(f"{source}:{number}: invalid variable name {key!r}")
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        values[key] = value
    return values


def load_env_file(path: Path | None = None) -> dict[str, str]:
    """Load an environment file, returning an empty mapping when it is absent."""
    target = Path(path) if path is not None else env_file_path()
    try:
        text = target.read_text("utf-8")
    except FileNotFoundError:
        return {}
    return parse_env_text(text, source=target)


def iter_export_items(values: Mapping[str, str]) -> Iterator[str]:
    """Yield key, value, key, value ... in a stable order for NUL-delimited piping."""
    for key in sorted(values):
        yield key
        yield values[key]


def rewrite_env_file(destination: Path, values: Mapping[str, str]) -> bool:
    """Update assignments in place, appending keys the file does not carry yet.

    Comments, blank lines, unrelated keys and their order are preserved so the
    example file remains the readable reference. Returns ``True`` when the file
    content changed.
    """
    try:
        original = destination.read_text("utf-8")
    except FileNotFoundError:
        original = ""
    lines = original.splitlines()
    remaining = dict(values)
    for index, raw in enumerate(lines):
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key = line.split("=", 1)[0].strip()
        if key in remaining:
            lines[index] = f"{key}={remaining.pop(key)}"
    for key, value in remaining.items():
        lines.append(f"{key}={value}")
    updated = "\n".join(lines)
    if original:
        updated += "\n"
    if updated == original:
        return False
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(destination.name + ".tmp")
    try:
        temporary.write_text(updated, "utf-8")
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    return True


def ensure_env_file(
    destination: Path,
    *,
    example: Path,
) -> bool:
    """Create ``destination`` from ``example`` when it does not exist yet.

    Returns ``True`` when a file was written. The example already carries the
    built-in defaults, including the documented dataset root, so the created file
    is the effective configuration on this machine.
    """
    if destination.exists():
        return False
    try:
        text = example.read_text("utf-8")
    except OSError as exc:
        raise EnvFileError(f"Cannot read {example}: {exc}") from exc
    # Validate before writing so a broken example never becomes a broken .env.
    parse_env_text(text, source=example)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(destination.name + ".tmp")
    try:
        temporary.write_text(text, "utf-8")
        os.replace(temporary, destination)
    finally:
        temporary.unlink(missing_ok=True)
    return True


def _main(argv: list[str]) -> int:
    arguments = list(argv)
    action = arguments.pop(0) if arguments else "--help"
    get_key: str | None = None
    if action == "--get" and arguments:
        get_key = arguments.pop(0)
    file_argument: str | None = None
    example_argument: str | None = None
    assignments: dict[str, str] = {}
    while arguments:
        option = arguments.pop(0)
        if option == "--file" and arguments:
            file_argument = arguments.pop(0)
        elif option == "--example" and arguments:
            example_argument = arguments.pop(0)
        elif option == "--set" and arguments:
            assignment = arguments.pop(0)
            if "=" not in assignment:
                print(f"--set expects KEY=VALUE; got {assignment!r}", file=sys.stderr)
                return 2
            key, value = assignment.split("=", 1)
            if not _KEY.fullmatch(key.strip()):
                print(f"--set has an invalid variable name: {key!r}", file=sys.stderr)
                return 2
            assignments[key.strip()] = value.strip()
        else:
            print(f"Unknown argument: {option}", file=sys.stderr)
            return 2
    target = (
        Path(os.path.abspath(os.path.expanduser(file_argument)))
        if file_argument
        else env_file_path()
    )
    try:
        if action == "--get" and get_key is not None:
            print(load_env_file(target).get(get_key, ""))
            return 0
        if action == "--update":
            rewrite_env_file(target, assignments)
            return 0
        if action == "--export-null":
            for item in iter_export_items(load_env_file(target)):
                sys.stdout.write(item)
                sys.stdout.write("\0")
            return 0
        if action == "--ensure":
            example = (
                Path(os.path.abspath(os.path.expanduser(example_argument)))
                if example_argument
                else project_root() / DEFAULT_EXAMPLE_FILENAME
            )
            if ensure_env_file(target, example=example):
                print(f"Created {target} from {example}", file=sys.stderr)
            return 0
    except EnvFileError as exc:
        print(str(exc), file=sys.stderr)
        return 1
    print(
        "Usage: python -m batteryland.env_file "
        "(--export-null|--ensure|--update|--get KEY) [--file PATH] [--example PATH] "
        "[--set KEY=VALUE ...]",
        file=sys.stderr,
    )
    return 2


if __name__ == "__main__":
    sys.exit(_main(sys.argv[1:]))

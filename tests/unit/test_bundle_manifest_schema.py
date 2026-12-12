"""The frozen manifest schema keeps the download/path pairing the model enforces."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

SCHEMA = Path(__file__).resolve().parents[2] / "docs/schemas/bundle-manifest-v1.json"


def _slot_rules() -> list[dict[str, Any]]:
    document = json.loads(SCHEMA.read_text(encoding="utf-8"))
    return document["$defs"]["Slot"]["allOf"]


def test_download_kind_and_path_require_each_other() -> None:
    rules = _slot_rules()

    assert {"if": {"required": ["kind"]}, "then": {"required": ["path"]}} in rules
    assert {"if": {"required": ["path"]}, "then": {"required": ["kind"]}} in rules

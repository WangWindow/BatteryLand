"""Fail model export clearly when the fake provider is selected.

The real export service launches this worker in the training interpreter.  The
fake has no model format, so it writes the documented error envelope and exits
non-zero; the service turns that into a user-facing provider error instead of a
crash.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path


def main() -> None:
    request = Path(sys.argv[1])
    outcome = request.parent / "worker-result.json"
    outcome.write_text(
        json.dumps({"error": "The fake provider does not implement model export"}),
        encoding="utf-8",
    )
    raise SystemExit(1)


if __name__ == "__main__":
    main()

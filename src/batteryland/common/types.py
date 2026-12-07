"""Shared value aliases that framework-agnostic modules may import.

This module must stay importable in the training interpreter, which does not
install the backend's SQLAlchemy dependency, so it deliberately imports nothing
from the rest of the backend.
"""

from typing import Any

type Record = dict[str, Any]

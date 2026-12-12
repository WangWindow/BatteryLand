"""Write the FastAPI contract without starting the application lifespan."""

import json
import sys
from pathlib import Path

from batteryland.api.app import create_app
from batteryland.app.config import Settings


def main() -> None:
    """Write the current API document to stdout for client generation."""
    json.dump(create_app(Settings(data_dir=Path("."))).openapi(), sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()

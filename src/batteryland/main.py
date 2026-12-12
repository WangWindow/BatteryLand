"""Compatibility entry point for ``python -m batteryland.main``.

The command-line application lives in :mod:`batteryland.app.main`. This module
keeps the old invocation and the console script of installed environments
working, so an upgrade does not break existing start commands.
"""

from batteryland.app.main import main

__all__ = ["main"]

if __name__ == "__main__":
    main()

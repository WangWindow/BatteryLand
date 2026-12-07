"""Example bundle entry. Stage 0 verifies the file but never imports it."""


def register(api: object) -> None:
    raise RuntimeError("Stage 0 never executes bundle code")

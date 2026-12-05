"""Extract component references from a native DeepPlatform configuration."""

from collections.abc import Iterable

from batteryland.db.contracts import Record

_NON_COMPONENT_SCOPES = frozenset({"mate"})


def component_references(config: Record) -> list[tuple[str, str]]:
    """Return the ``(scope, type)`` pairs a configuration mentions.

    Native configurations place component entries directly under their registry
    scope (``model``, ``datafactory``, ``others`` and so on). Entries are either
    a single object or a list of objects with a ``type`` field. The probe stays
    shallow: parameter objects legitimately contain nested ``type`` values that
    are not component registrations.
    """
    if not isinstance(config, dict):
        return []
    found: set[tuple[str, str]] = set()
    for scope, entry in config.items():
        if not isinstance(scope, str) or scope.casefold() in _NON_COMPONENT_SCOPES:
            continue
        entries: Iterable[object] = entry if isinstance(entry, list) else (entry,)
        for item in entries:
            if not isinstance(item, dict):
                continue
            name = item.get("type")
            if isinstance(name, str) and name.strip():
                found.add((scope.casefold(), name.strip().casefold()))
    return sorted(found)

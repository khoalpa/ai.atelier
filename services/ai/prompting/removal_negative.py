"""Removal-specific failure modes. Keep material and anatomy terms local to a fill mode."""

from .catalog import RUNTIME_DEFAULTS, read_catalog

_defaults = RUNTIME_DEFAULTS["removalNegative"]
COMMON = _defaults["common"]
MODES = {k.split(".", 1)[1]: v for k, v in _defaults.items() if k.startswith("modes.")}
TARGETS = {k.split(".", 1)[1]: v for k, v in _defaults.items() if k.startswith("targets.")}


def compose(target, mode, corrective=False, extra=""):
    overrides = read_catalog().get("removalNegative", {})
    keys = ["targets." + (target if target in TARGETS else "custom"),
            "modes." + (mode if mode in MODES else "background"), "common"]
    if corrective:
        keys.append("corrective")
    return merge_terms(*(overrides.get(key, _defaults[key]) for key in keys), extra)


def merge_terms(*terms):
    unique = {}
    for group in terms:
        for term in group.split(","):
            term = term.strip()
            if term:
                unique.setdefault(term.casefold(), term)
    return ", ".join(unique.values())

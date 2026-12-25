"""Land-manager taxonomy normalization for PAD-US.

PAD-US codes the manager in ``Mang_Name`` ("BLM", "SLB", ...). Those codes map
to a small readable set in config, which the client reads too, so the map and
the answer cannot disagree. Spelled-out names are matched on whole words.
Pure functions only.
"""

from __future__ import annotations

import re
from functools import lru_cache

from pipelines.shared.config import AppConfig, load_config

# Whole words or phrases, first match wins. Whole words matter: "TRUST " is
# not "ST ", and "PRESERVATION" is not a reservation.
_NAME_RULES: tuple[tuple[str, re.Pattern[str]], ...] = tuple(
    (key, re.compile(rf"\b(?:{pattern})\b"))
    for key, pattern in (
        ("federal_blm", "BLM|BUREAU OF LAND MANAGEMENT"),
        ("federal_usfs", "USFS|FOREST SERVICE"),
        ("federal_nps", "NPS|NATIONAL PARK SERVICE"),
        (
            "federal_other",
            "FWS|US FISH AND WILDLIFE|BUREAU OF RECLAMATION|DOD|ARMY|AIR FORCE|NAVY|TVA|USBR",
        ),
        ("tribal", "TRIBAL|TRIBE|INDIAN|NATION|RESERVATION"),
        ("state", "STATE|DIVISION OF WILDLIFE|DEPT OF NATURAL"),
    )
)


@lru_cache(maxsize=1)
def _codes() -> dict[str, str]:
    return {code: entry.class_key for code, entry in load_config().manager_codes.items()}


def normalize_manager(
    *,
    mang_type: str | None,
    mang_name: str | None,
    category: str | None = None,
) -> str:
    """Map raw PAD-US fields to a taxonomy key from ``manager_taxonomy``.

    Never raises: anything unrecognized becomes ``unknown`` (or ``private``
    when PAD-US marks the gap explicitly), because a wrong guess about land
    status is worse than an honest unknown.
    """
    code = _codes().get((mang_name or "").strip().upper())
    if code is not None:
        return code
    haystack = f"{mang_name or ''} {mang_type or ''} {category or ''}".upper()
    for key, pattern in _NAME_RULES:
        if pattern.search(haystack):
            return key
    if re.search(r"\bPRIVATE\b", haystack) or (category or "").upper() == "PUBG":
        return "private"
    return "unknown"


def validate_taxonomy_keys(app_config: AppConfig, keys: set[str]) -> list[str]:
    """Return any keys not present in the configured taxonomy."""
    known = {c.key for c in app_config.manager_taxonomy}
    return sorted(keys - known)

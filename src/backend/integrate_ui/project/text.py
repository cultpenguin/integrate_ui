"""Small text helpers shared by the project modules. Never imports `integrate`."""

import unicodedata
from datetime import UTC, datetime


def clean_text(text: str) -> str:
    """Replace control characters and lone surrogates (undecodable bytes) with U+FFFD, so JSON never fails."""
    return "".join("�" if unicodedata.category(char) in ("Cc", "Cs") else char for char in text)


def iso_utc(timestamp: float) -> str | None:
    """A POSIX timestamp as `YYYY-MM-DDTHH:MM:SS+00:00`, or `None` when it is out of range."""
    try:
        return datetime.fromtimestamp(timestamp, UTC).isoformat(timespec="seconds")
    except (OverflowError, OSError, ValueError):
        return None

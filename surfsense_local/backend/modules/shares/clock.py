"""The two times a link is judged by: now in UTC, and today in Vietnam."""

from datetime import UTC, datetime, timedelta, timezone

# Vietnam keeps no daylight saving, so a fixed offset is exact, and needs no
# time zone database in the image.
_VIETNAM = timezone(timedelta(hours=7))


def now() -> datetime:
    """Aware UTC, as every time read back from the database is."""
    return datetime.now(UTC)


def today() -> str:
    """The day a link's question count belongs to."""
    return datetime.now(_VIETNAM).date().isoformat()


def iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat().replace("+00:00", "Z")

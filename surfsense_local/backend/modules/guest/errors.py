"""Every refusal a visitor gets: a code and nothing about the inside."""


class GuestError(Exception):
    def __init__(self, status: int, code: str, retry_after: int | None = None) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.retry_after = retry_after


def link_unavailable() -> GuestError:
    """One answer for a wrong, revoked, expired or paused link."""
    return GuestError(404, "link_unavailable")


def not_found() -> GuestError:
    return GuestError(404, "not_found")


def model_unavailable() -> GuestError:
    return GuestError(503, "model_unavailable")

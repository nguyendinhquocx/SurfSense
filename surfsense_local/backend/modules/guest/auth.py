"""Who a visitor is, and whether this link lets them in."""

import base64
import hashlib
import hmac
import ipaddress
import os
import secrets
import threading
import time

from fastapi import Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from modules.guest.errors import GuestError, link_unavailable
from modules.shares.clock import now
from modules.shares.models import ShareLink
from modules.shares.secrets import password_matches, token_hash
from shared.secrets import install_digest

TOKEN_HEADER = "x-share-token"
_COOKIE_PATH = "/api/guest"
_VISITOR_COOKIE = "nb_v"
_VISITOR_SECONDS = 30 * 24 * 3600
_UNLOCK_SECONDS = 12 * 3600


def open_link(session: Session, token: str) -> ShareLink:
    """The link a token names, if it may be used right now."""
    share = session.scalar(
        select(ShareLink).where(ShareLink.token_hash == token_hash(token))
    )
    if share is None or not share.enabled:
        raise link_unavailable()
    if share.expires_at is not None and share.expires_at <= now():
        raise link_unavailable()
    return share


def presented_token(request: Request) -> str:
    token = request.headers.get(TOKEN_HEADER, "")
    if not token or len(token) > 128:
        raise link_unavailable()
    return token


def visitor_of(request: Request) -> str | None:
    """The stored form of this browser's visitor cookie."""
    value = request.cookies.get(_VISITOR_COOKIE, "")
    # Only what we minted: long enough that nobody lands on another's by guessing.
    if len(value) < 43 or len(value) > 64:
        return None
    return hashlib.sha256(value.encode()).hexdigest()


def new_visitor(response: Response) -> str:
    value = secrets.token_urlsafe(32)
    _set_cookie(response, _VISITOR_COOKIE, value, _VISITOR_SECONDS)
    return hashlib.sha256(value.encode()).hexdigest()


def is_unlocked(request: Request, share: ShareLink) -> bool:
    if share.password_hash is None:
        return True
    expires, _, signature = request.cookies.get(_unlock_cookie(share), "").partition(
        "."
    )
    if not expires.isdigit() or int(expires) < time.time():
        return False
    return hmac.compare_digest(signature.encode(), _sign(share, int(expires)).encode())


def require_unlocked(request: Request, share: ShareLink) -> None:
    if not is_unlocked(request, share):
        raise GuestError(401, "password_required")


def grant_unlock(response: Response, share: ShareLink) -> None:
    expires = int(time.time()) + _UNLOCK_SECONDS
    _set_cookie(
        response,
        _unlock_cookie(share),
        f"{expires}.{_sign(share, expires)}",
        _UNLOCK_SECONDS,
    )


def _unlock_cookie(share: ShareLink) -> str:
    return f"nb_u_{share.id}"


def _sign(share: ShareLink, expires: int) -> str:
    """Bound to the link, to its current password, and to when it lapses."""
    claim = f"{share.id}.{share.password_version}.{expires}.{share.token_hash}"
    digest = hmac.new(
        install_digest("guest-unlock"), claim.encode(), hashlib.sha256
    ).digest()
    return base64.urlsafe_b64encode(digest).decode().rstrip("=")


def _set_cookie(response: Response, name: str, value: str, seconds: int) -> None:
    response.set_cookie(
        name,
        value,
        max_age=seconds,
        path=_COOKIE_PATH,
        secure=True,
        httponly=True,
        samesite="strict",
    )


def client_address(request: Request) -> str:
    """Whom failed passwords count against. The same rule as the access service's.

    Behind a tunnel every visitor arrives from one address, so the proxy's own
    header is read when configured: exactly one address, or a shared bucket.
    """
    name = os.environ.get("SURFSENSE_CLIENT_IP_HEADER", "").strip().lower()
    if name:
        values = request.headers.getlist(name)
        return _network(values[0]) if len(values) == 1 else "unverified"
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[-1].strip()
    return forwarded or (request.client.host if request.client else "unverified")


def _network(value: str) -> str:
    try:
        address = ipaddress.ip_address(value.strip())
    except ValueError:
        return "unverified"
    if isinstance(address, ipaddress.IPv4Address):
        return str(address)
    if address.ipv4_mapped:
        return str(address.ipv4_mapped)
    # One subscriber holds at least a /64.
    return str(ipaddress.ip_network((address, 64), strict=False))


class GuessLimit:
    """Five wrong passwords a minute per client and link, in a bounded table."""

    LIMIT = 5
    WINDOW = 60.0
    MAX_CLIENTS = 10_000

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._failures: dict[str, list[float]] = {}

    def count(self, key: str) -> None:
        """Take one guess, or refuse. Counted before the hash, so guesses sent at
        once cannot all pass."""
        with self._lock:
            moment = time.monotonic()
            if key not in self._failures and len(self._failures) >= self.MAX_CLIENTS:
                self._sweep(moment)
                if len(self._failures) >= self.MAX_CLIENTS:
                    key = "overflow"
            recent = [
                at for at in self._failures.get(key, []) if moment - at < self.WINDOW
            ]
            if len(recent) >= self.LIMIT:
                self._failures[key] = recent
                raise GuestError(
                    429,
                    "too_many_attempts",
                    retry_after=int(recent[0] + self.WINDOW - moment) + 1,
                )
            self._failures[key] = [*recent, moment]

    def clear(self, key: str) -> None:
        with self._lock:
            self._failures.pop(key, None)

    def _sweep(self, moment: float) -> None:
        for key, failed in list(self._failures.items()):
            if all(moment - at >= self.WINDOW for at in failed):
                del self._failures[key]


class PasswordChecks:
    """scrypt is slow on purpose: two run at once, a few wait, the rest are told so."""

    AT_ONCE = 2
    WAITING = 8

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._inside = 0
        self._running = threading.Semaphore(self.AT_ONCE)

    def matches(self, stored: str, password: str) -> bool:
        with self._lock:
            if self._inside >= self.AT_ONCE + self.WAITING:
                raise GuestError(429, "busy")
            self._inside += 1
        try:
            with self._running:
                return password_matches(stored, password)
        finally:
            with self._lock:
                self._inside -= 1

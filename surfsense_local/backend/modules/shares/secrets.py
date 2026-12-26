"""Link tokens and link passwords."""

import base64
import hashlib
import hmac
import os
import secrets

# The interactive-login cost the access service uses for the owner's password.
_SCRYPT = {"n": 2**14, "r": 8, "p": 1}


def new_token() -> str:
    """256 bits, so a link is not found by trying."""
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def password_hash(password: str) -> str:
    salt = os.urandom(16)
    key = hashlib.scrypt(password.encode(), salt=salt, **_SCRYPT)
    return ".".join(base64.b64encode(part).decode() for part in (salt, key))


def password_matches(stored: str, password: str) -> bool:
    salt, key = (base64.b64decode(part) for part in stored.split("."))
    return hmac.compare_digest(
        hashlib.scrypt(password.encode(), salt=salt, **_SCRYPT), key
    )

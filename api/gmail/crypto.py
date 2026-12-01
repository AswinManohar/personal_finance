from __future__ import annotations

import base64
from dataclasses import dataclass
import hashlib
import hmac
import json
import os
import time
from typing import Any, Optional

from cryptography.fernet import Fernet, InvalidToken


class GmailConfigError(Exception):
    """Raised when Gmail OAuth configuration or encryption key is missing or invalid."""


@dataclass(frozen=True)
class GmailOAuthConfig:
    client_id: str
    client_secret: str
    redirect_uri: str
    encryption_key: str


def _make_fernet(key: str) -> Fernet:
    if not isinstance(key, str) or not key.strip():
        raise GmailConfigError("GMAIL_TOKEN_ENCRYPTION_KEY is missing or empty.")
    try:
        return Fernet(key.strip().encode("utf-8"))
    except (ValueError, TypeError) as exc:
        raise GmailConfigError(
            "GMAIL_TOKEN_ENCRYPTION_KEY must be a valid URL-safe base64-encoded 32-byte Fernet key."
        ) from exc


def encrypt_token(plaintext: str, key: str) -> str:
    """Encrypt a Gmail refresh token at rest using Fernet."""
    fernet = _make_fernet(key)
    return fernet.encrypt(plaintext.encode("utf-8")).decode("ascii")


def decrypt_token(ciphertext: str, key: str) -> str:
    """Decrypt a Fernet-encrypted Gmail refresh token."""
    fernet = _make_fernet(key)
    try:
        return fernet.decrypt(ciphertext.encode("utf-8")).decode("utf-8")
    except InvalidToken as exc:
        raise ValueError("Invalid encrypted Gmail token or encryption key.") from exc


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> bytes:
    padding = "=" * ((4 - (len(encoded) % 4)) % 4)
    return base64.urlsafe_b64decode(encoded + padding)


def _hmac_signature(encoded_payload: str, key: str) -> str:
    digest = hmac.new(
        key.strip().encode("utf-8"),
        encoded_payload.encode("ascii"),
        hashlib.sha256,
    ).digest()
    return _b64url_encode(digest)


def sign_oauth_state(payload: dict[str, Any], key: str) -> str:
    """Sign an OAuth state payload with HMAC-SHA256 and an `iat` timestamp."""
    if not isinstance(key, str) or not key.strip():
        raise GmailConfigError("Signing key is missing or empty.")
    body = dict(payload)
    body.setdefault("iat", int(time.time()))
    raw_json = json.dumps(body, separators=(",", ":"), sort_keys=True).encode("utf-8")
    encoded_payload = _b64url_encode(raw_json)
    signature = _hmac_signature(encoded_payload, key)
    return f"{encoded_payload}.{signature}"


def verify_oauth_state(
    state: str,
    key: str,
    max_age_seconds: int = 600,
) -> dict[str, Any]:
    """Verify HMAC-SHA256 signature and `iat` freshness of an OAuth state token."""
    if not isinstance(key, str) or not key.strip():
        raise GmailConfigError("Signing key is missing or empty.")
    if not isinstance(state, str) or "." not in state:
        raise ValueError("Malformed OAuth state.")

    parts = state.split(".")
    if len(parts) != 2 or not parts[0] or not parts[1]:
        raise ValueError("Malformed OAuth state.")

    encoded_payload, provided_sig = parts
    expected_sig = _hmac_signature(encoded_payload, key)
    if not hmac.compare_digest(expected_sig, provided_sig):
        raise ValueError("Invalid OAuth state signature.")

    try:
        decoded = json.loads(_b64url_decode(encoded_payload).decode("utf-8"))
    except Exception as exc:
        raise ValueError("Malformed OAuth state payload.") from exc

    if not isinstance(decoded, dict):
        raise ValueError("OAuth state payload must be a JSON object.")

    iat = decoded.get("iat")
    if not isinstance(iat, (int, float)) or isinstance(iat, bool):
        raise ValueError("OAuth state is missing a valid issued-at timestamp.")

    now = time.time()
    if now - float(iat) > max_age_seconds:
        raise ValueError("OAuth state has expired.")
    if float(iat) - now > 60:
        raise ValueError("OAuth state issued-at timestamp is in the future.")

    return decoded


def require_encryption_key() -> str:
    """Read and validate `GMAIL_TOKEN_ENCRYPTION_KEY` from the environment."""
    key = os.getenv("GMAIL_TOKEN_ENCRYPTION_KEY", "").strip()
    _make_fernet(key)
    return key


def load_gmail_oauth_config() -> Optional[GmailOAuthConfig]:
    """Load Gmail OAuth config from env vars, or return None when unconfigured."""
    client_id = os.getenv("GOOGLE_OAUTH_CLIENT_ID", "").strip()
    client_secret = os.getenv("GOOGLE_OAUTH_CLIENT_SECRET", "").strip()
    redirect_uri = os.getenv("GOOGLE_OAUTH_REDIRECT_URI", "").strip()
    encryption_key = os.getenv("GMAIL_TOKEN_ENCRYPTION_KEY", "").strip()

    if not (client_id and client_secret and redirect_uri and encryption_key):
        return None

    _make_fernet(encryption_key)
    return GmailOAuthConfig(
        client_id=client_id,
        client_secret=client_secret,
        redirect_uri=redirect_uri,
        encryption_key=encryption_key,
    )

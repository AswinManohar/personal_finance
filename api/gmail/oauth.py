from __future__ import annotations

from typing import Any, Optional
from urllib.parse import urlencode

import httpx

from api.gmail.crypto import GmailOAuthConfig

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_REVOKE_URL = "https://oauth2.googleapis.com/revoke"
GMAIL_PROFILE_URL = "https://gmail.googleapis.com/gmail/v1/users/me/profile"
GMAIL_OAUTH_SCOPE = "https://www.googleapis.com/auth/gmail.readonly email"


class GmailOAuthError(Exception):
    """Raised when a Google OAuth or Gmail profile HTTP exchange fails."""

    def __init__(self, message: str, *, code: str = "GMAIL_OAUTH_FAILED"):
        super().__init__(message)
        self.code = code


def build_auth_url(client_id: str, redirect_uri: str, state: str) -> str:
    """Build the Google OAuth consent URL requesting offline readonly Gmail access."""
    params = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": GMAIL_OAUTH_SCOPE,
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
    }
    return f"{GOOGLE_AUTH_URL}?{urlencode(params)}"


async def exchange_code(
    code: str,
    config: GmailOAuthConfig,
    client: httpx.AsyncClient,
) -> dict[str, Any]:
    """Exchange an authorization code for access and refresh tokens."""
    try:
        resp = await client.post(
            GOOGLE_TOKEN_URL,
            data={
                "code": code,
                "client_id": config.client_id,
                "client_secret": config.client_secret,
                "redirect_uri": config.redirect_uri,
                "grant_type": "authorization_code",
            },
        )
    except httpx.HTTPError as exc:
        raise GmailOAuthError(f"Failed to contact Google token endpoint: {exc}") from exc

    try:
        data = resp.json()
    except ValueError as exc:
        raise GmailOAuthError(
            f"Google token endpoint returned invalid JSON (HTTP {resp.status_code})."
        ) from exc

    if resp.status_code >= 400 or not isinstance(data, dict):
        err_desc = data.get("error_description") or data.get("error") if isinstance(data, dict) else ""
        raise GmailOAuthError(
            f"Google token exchange failed (HTTP {resp.status_code}): {err_desc or 'unknown error'}."
        )

    access_token = data.get("access_token")
    refresh_token = data.get("refresh_token")
    if not access_token:
        raise GmailOAuthError("Google OAuth response is missing an access_token.")
    if not refresh_token:
        raise GmailOAuthError(
            "Google OAuth response did not include a refresh_token; ensure consent prompt was shown.",
            code="MISSING_REFRESH_TOKEN",
        )

    return {
        "access_token": str(access_token),
        "refresh_token": str(refresh_token),
        "expires_in": data.get("expires_in"),
        "scope": data.get("scope"),
    }


async def refresh_access_token(
    refresh_token: str,
    config: GmailOAuthConfig,
    client: httpx.AsyncClient,
) -> tuple[Optional[str], bool]:
    """Refresh an access token. Returns `(access_token, invalid_grant)`."""
    try:
        resp = await client.post(
            GOOGLE_TOKEN_URL,
            data={
                "client_id": config.client_id,
                "client_secret": config.client_secret,
                "refresh_token": refresh_token,
                "grant_type": "refresh_token",
            },
        )
    except httpx.HTTPError:
        return None, False

    try:
        data = resp.json()
    except ValueError:
        data = None

    if resp.status_code >= 400 or not isinstance(data, dict):
        invalid_grant = isinstance(data, dict) and data.get("error") == "invalid_grant"
        return None, invalid_grant

    access_token = data.get("access_token")
    if not access_token:
        return None, False
    return str(access_token), False


async def fetch_gmail_profile_email(
    access_token: str,
    client: httpx.AsyncClient,
) -> str:
    """Fetch the authenticated Gmail account's email address."""
    try:
        resp = await client.get(
            GMAIL_PROFILE_URL,
            headers={"Authorization": f"Bearer {access_token}"},
        )
    except httpx.HTTPError as exc:
        raise GmailOAuthError(f"Failed to fetch Gmail profile: {exc}") from exc

    if resp.status_code >= 400:
        raise GmailOAuthError(f"Gmail profile request failed (HTTP {resp.status_code}).")

    try:
        data = resp.json()
    except ValueError as exc:
        raise GmailOAuthError("Gmail profile returned invalid JSON.") from exc

    email = data.get("emailAddress") if isinstance(data, dict) else None
    if not email:
        raise GmailOAuthError("Gmail profile response is missing emailAddress.")
    return str(email)


async def revoke_token(token: str, client: httpx.AsyncClient) -> None:
    """Best-effort revocation of a Google OAuth token."""
    try:
        await client.post(GOOGLE_REVOKE_URL, data={"token": token})
    except httpx.HTTPError:
        return

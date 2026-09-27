import base64
import hashlib
import hmac
import json
import os
from dotenv import load_dotenv
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials, APIKeyHeader
from supabase import create_client, Client
from typing import Optional

# Load environment variables
load_dotenv()

SUPABASE_URL = os.getenv("SUPABASE_URL", "")
SUPABASE_KEY = os.getenv("SUPABASE_KEY", "")


def _is_service_role_key(key: str) -> bool:
    """
    True only for a key that actually bypasses RLS.

    This used to be `os.getenv(...) or SUPABASE_KEY`, which silently degraded to
    the anon key when no service-role key was configured. That degradation was
    invisible for as long as RLS was unenforced — the integration feeds appeared
    to work, and would have started returning an empty list the moment RLS was
    switched on, with no error to explain why. A missing key must be loud.

    The anon key is still accepted *if* it is genuinely a service-role key —
    some deployments put it in SUPABASE_KEY — so this inspects the role rather
    than trusting the variable's name. The token is our own configuration, not a
    credential being authenticated, so decoding it unverified is appropriate;
    Supabase verifies it for real on every request.
    """
    if not key:
        return False
    # Newer-style Supabase secret keys are opaque, not JWTs.
    if key.startswith("sb_secret_"):
        return True
    if key.startswith("sb_publishable_"):
        return False
    try:
        payload = key.split(".")[1]
        payload += "=" * (-len(payload) % 4)  # re-pad; JWT strips base64 padding
        return json.loads(base64.urlsafe_b64decode(payload)).get("role") == "service_role"
    except Exception:
        # Unrecognised shape: refuse rather than assume it bypasses RLS.
        return False


_configured_service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "") or SUPABASE_KEY
SUPABASE_SERVICE_ROLE_KEY = _configured_service_key if _is_service_role_key(_configured_service_key) else ""

# The key the CRUD and statement-review endpoints query with.
#
# The backend never holds a user session to hand PostgREST: it verifies the
# caller's JWT (or personal token) itself and then scopes every query with
# `.eq("user_key", user_id)`. Under RLS the anon key therefore sees nothing —
# auth.uid() is null for it — so the data client has to be the service-role key
# and application code is the access control. Every query in api/routers and
# api/statement_review filters on user_key; keep it that way.
SUPABASE_DATA_KEY = SUPABASE_SERVICE_ROLE_KEY or SUPABASE_KEY

if not SUPABASE_SERVICE_ROLE_KEY:
    # Loud at import, not at the first confusing empty response.
    print(
        "WARNING: no service-role key configured (SUPABASE_SERVICE_ROLE_KEY). "
        "RLS is enforced on every table, so with only the anon key the expense "
        "endpoints, statement review and the integration feeds will all return "
        "nothing. Set SUPABASE_SERVICE_ROLE_KEY (or make SUPABASE_KEY the "
        "service-role key)."
    )
PERSONAL_API_TOKEN = os.getenv("PERSONAL_API_TOKEN")
PERSONAL_USER_ID = os.getenv("PERSONAL_USER_ID")

# Initialize lazily to avoid startup-time crashes in Cloud Run revisions.
_supabase_client: Optional[Client] = None
_supabase_init_error: Optional[str] = None
_service_supabase_client: Optional[Client] = None
_service_supabase_init_error: Optional[str] = None


def get_supabase_client() -> Optional[Client]:
    global _supabase_client, _supabase_init_error

    if _supabase_client is not None:
        return _supabase_client
    if _supabase_init_error is not None:
        return None
    if not SUPABASE_URL or not SUPABASE_DATA_KEY:
        return None

    try:
        _supabase_client = create_client(SUPABASE_URL, SUPABASE_DATA_KEY)
        return _supabase_client
    except Exception as exc:
        _supabase_init_error = str(exc)
        print(f"Supabase initialization error: {exc}")
        return None


def get_service_supabase_client() -> Optional[Client]:
    """Service-role client used only by read-only integration endpoints."""
    global _service_supabase_client, _service_supabase_init_error

    if _service_supabase_client is not None:
        return _service_supabase_client
    if _service_supabase_init_error is not None:
        return None
    if not SUPABASE_URL or not SUPABASE_SERVICE_ROLE_KEY:
        return None

    try:
        _service_supabase_client = create_client(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
        return _service_supabase_client
    except Exception as exc:
        _service_supabase_init_error = str(exc)
        print(f"Service Supabase initialization error: {exc}")
        return None


# Security scheme
security = HTTPBearer(auto_error=False)
personal_token_header = APIKeyHeader(name="X-Personal-Token", auto_error=False)

def get_current_user_id(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(security),
    personal_token: Optional[str] = Depends(personal_token_header),
) -> str:
    """
    Returns the user ID from either:
    1) Supabase Bearer JWT (default app auth), or
    2) X-Personal-Token + PERSONAL_USER_ID (automation auth).
    """
    if credentials and credentials.credentials:
        supabase = get_supabase_client()
        if not supabase:
            detail = "Supabase credentials are not configured on the server"
            if _supabase_init_error:
                detail = "Supabase client failed to initialize on the server"
            raise HTTPException(status_code=500, detail=detail)
        token = credentials.credentials
        try:
            # Verify the token using Supabase Auth
            user = supabase.auth.get_user(token)
            if user and user.user:
                return user.user.id
        except Exception as e:
            print(f"Auth Error (Bearer): {e}")

    if personal_token:
        if not PERSONAL_API_TOKEN or not PERSONAL_USER_ID:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="PERSONAL_API_TOKEN and PERSONAL_USER_ID must be set for personal token auth",
            )
        # Constant-time: a plain == leaks how many leading bytes matched.
        if hmac.compare_digest(personal_token, PERSONAL_API_TOKEN):
            return PERSONAL_USER_ID

    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Could not validate credentials",
        headers={"WWW-Authenticate": "Bearer"},
    )


# --- Service-to-service integration auth (Life OS, Hermes) ------------------

# Integration tokens are accepted either as `Authorization: Bearer <token>` or as
# the dedicated `X-Integration-Token` header. They are stored hashed at rest, so
# a leaked database row cannot be replayed as a live credential.
integration_bearer = HTTPBearer(auto_error=False)
integration_token_header = APIKeyHeader(name="X-Integration-Token", auto_error=False)


def hash_integration_token(raw_token: str) -> str:
    """SHA-256 hex digest used to look up a token without storing it in clear text."""
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _lookup_integration_token(credentials, integration_token) -> tuple:
    """Resolve a raw integration token to (user_key, scope).

    `scope` is "read" or "read_write". A database that predates the scope
    column (supabase/migrations/20260927_integration_token_scope.sql) reads as
    "read" for every token, so shipping this before the migration can only
    ever refuse a write, never grant one.
    """
    raw_token = integration_token
    if not raw_token and credentials and credentials.credentials:
        raw_token = credentials.credentials

    if not raw_token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing integration token",
            headers={"WWW-Authenticate": "Bearer"},
        )

    supabase = get_service_supabase_client()
    if not supabase:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Integration backend is not configured (service-role key missing)",
        )

    token_hash = hash_integration_token(raw_token)

    def _select(columns: str):
        return (
            supabase.table("integration_tokens")
            .select(columns)
            .eq("token_hash", token_hash)
            .limit(1)
            .execute()
        )

    try:
        try:
            response = _select("user_key, scope")
        except Exception as exc:
            if "scope" not in str(exc):
                raise
            response = _select("user_key")
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Token validation failed: {exc}")

    if not response.data:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or revoked integration token",
            headers={"WWW-Authenticate": "Bearer"},
        )

    row = response.data[0]
    scope = "read_write" if row.get("scope") == "read_write" else "read"
    return row["user_key"], scope


def get_integration_user_key(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(integration_bearer),
    integration_token: Optional[str] = Depends(integration_token_header),
) -> str:
    """
    Validate a per-user integration token and return its owner's user_key.

    This grants read access scoped to a single user, whatever the token's
    scope. Each household member generates (and can revoke) their own token in
    Settings, so the allow-list is simply "whoever holds a valid, un-revoked
    token."
    """
    user_key, _scope = _lookup_integration_token(credentials, integration_token)
    return user_key


def get_integration_writer_key(
    credentials: Optional[HTTPAuthorizationCredentials] = Depends(integration_bearer),
    integration_token: Optional[str] = Depends(integration_token_header),
) -> str:
    """Like get_integration_user_key, but only for a token minted `read_write`.

    A read token is a valid credential asking for something it was not given,
    hence 403 rather than 401.
    """
    user_key, scope = _lookup_integration_token(credentials, integration_token)
    if scope != "read_write":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This integration token is read-only; generate one that can edit loans & stocks",
        )
    return user_key

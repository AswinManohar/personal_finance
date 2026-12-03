import { Capacitor, registerPlugin } from '@capacitor/core';
import type { ExpenseOwner } from '../types';

/**
 * Gmail authorization, kept entirely separate from app sign-in.
 *
 * The app signs into Supabase on Android with `signInWithIdToken`
 * (services/auth.ts), which yields an identity assertion and NO provider token.
 * There is therefore nothing to inherit: reading Gmail needs its own OAuth
 * grant, and this module is all of it. Nothing else in the app knows that
 * tokens exist.
 *
 * Supports connecting both household accounts (`me` and `partner`) directly on
 * mobile, each with its own SecureStore refresh token, in-memory access cache,
 * and single-flight refresh lock.
 *
 * `gmail.readonly` is a Google *restricted* scope. The consent screen must be
 * published (In production, unverified) — while it sits in Testing, Google
 * expires the refresh token every 7 days.
 *
 * PKCE with an Android-type client, so there is no client secret and no server
 * hop. The refresh token goes to EncryptedSharedPreferences via SecureStore,
 * never localStorage.
 */

interface SecureStorePlugin {
  get(options: { key: string }): Promise<{ value: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  remove(options: { key: string }): Promise<void>;
}

const secureStore = registerPlugin<SecureStorePlugin>('SecureStore');

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';

const CLIENT_ID = import.meta.env.VITE_GOOGLE_ANDROID_CLIENT_ID;
const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const REVOKE_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const GMAIL_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';

const refreshKeyFor = (owner: ExpenseOwner): string =>
  owner === 'partner' ? 'gmail.refresh_token.partner' : 'gmail.refresh_token';

const emailKeyFor = (owner: ExpenseOwner): string =>
  owner === 'partner' ? 'gmail.email.partner' : 'gmail.email.me';

/**
 * Custom-scheme callback, in the form Google documents for Android clients: the
 * scheme is the package name, which is what the authorization endpoint checks
 * against the client's registration. An Android client has no configurable
 * redirect list, so this is validated by convention rather than by lookup — get
 * the scheme wrong and it fails as `redirect_uri_mismatch`.
 *
 * Caught by its own intent-filter in AndroidManifest.xml, not the capture deep
 * link's — that one pins android:host="review" and would never match.
 *
 * Google disables this redirect method by default on Android clients created
 * after its 2024 custom-URI-scheme restriction, and the consent screen then
 * refuses the request with `invalid_request` / "Custom URI scheme is not
 * enabled for your Android client" — a console setting, not a bug here. Turn it
 * back on under the client's Advanced Settings ("Enable Custom URI scheme");
 * it can take up to a few hours to propagate. Distinct from
 * `redirect_uri_mismatch`, which means the scheme below stopped matching the
 * package name.
 */
const REDIRECT_URI = 'com.aswinmanohar.cashflow:/oauth2redirect';

interface CachedAccess {
  token: string;
  expiresAt: number;
}

/** In-memory only, per owner. Short-lived, and losing it on restart costs one refresh. */
const cachedAccess = new Map<ExpenseOwner, CachedAccess>();
/** Single-flight guard per owner: see the concurrent-refresh test. */
const refreshInFlight = new Map<ExpenseOwner, Promise<string | null>>();

export const __resetForTests = (): void => {
  cachedAccess.clear();
  refreshInFlight.clear();
};

const randomUrlSafe = (byteLength: number): string => {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
};

const challengeFor = async (verifier: string): Promise<string> => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=/g, '');
};

const readRefreshToken = async (owner: ExpenseOwner = 'me'): Promise<string | null> => {
  if (!Capacitor.isNativePlatform()) return null;
  try {
    const { value } = await secureStore.get({ key: refreshKeyFor(owner) });
    return value ?? null;
  } catch {
    return null;
  }
};

const clearConnectedEmail = (owner: ExpenseOwner): void => {
  try {
    localStorage.removeItem(emailKeyFor(owner));
  } catch {
    // Non-fatal: display metadata only.
  }
};

const writeConnectedEmail = (owner: ExpenseOwner, email: string): void => {
  try {
    localStorage.setItem(emailKeyFor(owner), email);
  } catch {
    // Non-fatal: display metadata only.
  }
};

export const readConnectedEmail = (owner: ExpenseOwner = 'me'): string | null => {
  try {
    const value = localStorage.getItem(emailKeyFor(owner));
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
};

const clearRefreshToken = async (owner: ExpenseOwner = 'me'): Promise<void> => {
  cachedAccess.delete(owner);
  clearConnectedEmail(owner);
  if (!Capacitor.isNativePlatform()) return;
  try {
    await secureStore.remove({ key: refreshKeyFor(owner) });
  } catch {
    // Nothing useful to do — the next call re-reads and finds it gone or not.
  }
};

export const isAuthorized = async (owner: ExpenseOwner = 'me'): Promise<boolean> =>
  (await readRefreshToken(owner)) !== null;

/**
 * Exchanges the stored refresh token for an access token.
 *
 * Behind a single-flight promise per owner: a poll fans out into several Gmail
 * calls, and without this each one would race to refresh. Google rejects the
 * losers, and the user sees "authorization expired" on a perfectly good grant.
 */
const refresh = async (owner: ExpenseOwner = 'me'): Promise<string | null> => {
  const existing = refreshInFlight.get(owner);
  if (existing) return existing;

  const flight = (async (): Promise<string | null> => {
    const refreshToken = await readRefreshToken(owner);
    if (!refreshToken) return null;

    try {
      const response = await fetch(TOKEN_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: CLIENT_ID,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
      });

      if (!response.ok) {
        // invalid_grant means the user revoked access, or Google expired the
        // token because the consent screen was left in Testing. Either way the
        // stored token is dead and keeping it would loop forever.
        const body = await response.json().catch(() => ({}));
        if (body?.error === 'invalid_grant') await clearRefreshToken(owner);
        return null;
      }

      const body = await response.json();
      const entry: CachedAccess = {
        token: body.access_token,
        // 60s of slack so a token cannot expire mid-request.
        expiresAt: Date.now() + (body.expires_in - 60) * 1000,
      };
      cachedAccess.set(owner, entry);
      return entry.token;
    } catch {
      return null;
    } finally {
      refreshInFlight.delete(owner);
    }
  })();

  refreshInFlight.set(owner, flight);
  return flight;
};

export const accessToken = async (owner: ExpenseOwner = 'me'): Promise<string | null> => {
  const cached = cachedAccess.get(owner);
  if (cached && cached.expiresAt > Date.now()) return cached.token;
  return refresh(owner);
};

/**
 * A Gmail API call with the bearer token attached.
 *
 * Returns null when there is no usable authorization, so callers branch on a
 * value rather than catching. On a 401 it refreshes once and retries — exactly
 * once, because a second 401 means something other than staleness.
 */
export const gmailFetch = async (
  path: string,
  owner: ExpenseOwner = 'me',
): Promise<Response | null> => {
  let token = await accessToken(owner);
  if (!token) return null;

  // A dropped network throws rather than resolving, and the contract above is
  // that callers branch on a value. Letting it escape would reject pollSparkasse
  // and leave the inbox component wedged mid-refresh.
  const call = async (bearer: string): Promise<Response | null> => {
    try {
      return await fetch(`${GMAIL_BASE}${path}`, {
        headers: { Authorization: `Bearer ${bearer}` },
      });
    } catch {
      return null;
    }
  };

  let response = await call(token);
  if (response?.status === 401) {
    cachedAccess.delete(owner);
    token = await refresh(owner);
    if (!token) return null;
    response = await call(token);
  }
  return response;
};

/**
 * Best-effort lookup of the connected Gmail address for display in settings.
 * Persists the result in localStorage under the owner's email key.
 */
export const fetchConnectedEmail = async (owner: ExpenseOwner = 'me'): Promise<string | null> => {
  const response = await gmailFetch('/profile', owner);
  if (!response?.ok) return readConnectedEmail(owner);
  const body = (await response.json().catch(() => null)) as { emailAddress?: unknown } | null;
  if (typeof body?.emailAddress === 'string' && body.emailAddress.trim()) {
    const email = body.emailAddress.trim();
    writeConnectedEmail(owner, email);
    return email;
  }
  return readConnectedEmail(owner);
};

/**
 * Opens Google's consent screen and stores the resulting refresh token.
 *
 * `prompt=consent select_account` is load-bearing: `consent` guarantees Google
 * returns a refresh token on re-authorization, and `select_account` ensures the
 * account picker opens so a second household mailbox (partner) can be chosen.
 *
 * The callback is caught with this module's OWN appUrlOpen listener. App.tsx
 * already has one for the capture deep link; Capacitor supports several, so the
 * two coexist and neither file needs to know about the other.
 */
export const authorize = async (owner: ExpenseOwner = 'me'): Promise<boolean> => {
  if (!Capacitor.isNativePlatform() || !CLIENT_ID) return false;

  const verifier = randomUrlSafe(64);
  const state = randomUrlSafe(16);
  const challenge = await challengeFor(verifier);

  const { App } = await import('@capacitor/app');
  const { Browser } = await import('@capacitor/browser');

  const code = await new Promise<string | null>(resolve => {
    let settled = false;
    let listenerHandle: { remove: () => Promise<void> } | null = null;

    void App.addListener('appUrlOpen', ({ url }) => {
      if (settled || !url.startsWith(REDIRECT_URI)) return;
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return;
      }
      if (parsed.searchParams.get('state') !== state) return;
      settled = true;
      const value = parsed.searchParams.get('code');
      void listenerHandle?.remove();
      void Browser.close().catch(() => {});
      resolve(value);
    }).then(handle => {
      listenerHandle = handle;
      if (settled) {
        void handle.remove();
        return;
      }
      // Best effort: if the user backs out of the custom tab there is no event
      // at all, so the promise would otherwise hang for the life of the app.
      setTimeout(() => {
        if (!settled) {
          settled = true;
          void handle.remove();
          resolve(null);
        }
      }, 5 * 60 * 1000);
    });

    void Browser.open({
      url:
        `${AUTH_ENDPOINT}?` +
        new URLSearchParams({
          client_id: CLIENT_ID,
          redirect_uri: REDIRECT_URI,
          response_type: 'code',
          scope: GMAIL_SCOPE,
          access_type: 'offline',
          prompt: 'consent select_account',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state,
        }),
    });
  });

  if (!code) return false;

  try {
    const response = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri: REDIRECT_URI,
      }),
    });
    if (!response.ok) return false;

    const body = await response.json();
    if (!body?.refresh_token) return false;

    await secureStore.set({ key: refreshKeyFor(owner), value: body.refresh_token });
    cachedAccess.set(owner, {
      token: body.access_token,
      expiresAt: Date.now() + (body.expires_in - 60) * 1000,
    });
    await fetchConnectedEmail(owner).catch(() => null);
    return true;
  } catch {
    return false;
  }
};

export const revoke = async (owner: ExpenseOwner = 'me'): Promise<void> => {
  const token = await readRefreshToken(owner);
  await clearRefreshToken(owner);
  if (token) {
    await fetch(REVOKE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
    }).catch(() => {});
  }
};

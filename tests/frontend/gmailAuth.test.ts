import { describe, it, expect, vi, beforeEach } from 'vitest';

const secureStore = vi.hoisted(() => ({
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
}));

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
  registerPlugin: () => secureStore,
}));

vi.mock('@capacitor/browser', () => ({
  Browser: { open: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('@capacitor/app', () => ({
  App: { addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }) },
}));

import {
  gmailFetch,
  isAuthorized,
  revoke,
  readConnectedEmail,
  fetchConnectedEmail,
  __resetForTests,
} from '../../services/gmailAuth';

/**
 * The refresh path is the part worth testing hardest. A stampede of parallel
 * refreshes would have Google reject all but one, and the losers would surface
 * to the user as "authorization expired" on a grant that is perfectly valid.
 */

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  __resetForTests();
  secureStore.get.mockResolvedValue({ value: 'stored-refresh-token' });
  secureStore.set.mockResolvedValue(undefined);
  secureStore.remove.mockResolvedValue(undefined);
});

describe('isAuthorized', () => {
  it('is true when a refresh token is stored', async () => {
    await expect(isAuthorized()).resolves.toBe(true);
  });

  it('is false when there is none', async () => {
    secureStore.get.mockResolvedValue({ value: null });
    await expect(isAuthorized()).resolves.toBe(false);
  });
});

describe('gmailFetch', () => {
  it('returns null rather than throwing when never authorized', async () => {
    secureStore.get.mockResolvedValue({ value: null });
    await expect(gmailFetch('/messages')).resolves.toBeNull();
  });

  it('refreshes once and attaches the token', async () => {
    const fetchMock = vi.fn()
      // token endpoint
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: 'fresh', expires_in: 3600 }),
      })
      // gmail call
      .mockResolvedValueOnce({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    const response = await gmailFetch('/messages');
    expect(response!.ok).toBe(true);

    const [, init] = fetchMock.mock.calls[1];
    expect(init.headers.Authorization).toBe('Bearer fresh');
  });

  it('refreshes exactly once for concurrent callers', async () => {
    let tokenCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('oauth2.googleapis.com')) {
        tokenCalls++;
        return { ok: true, json: async () => ({ access_token: 'fresh', expires_in: 3600 }) };
      }
      return { ok: true, status: 200 };
    });
    vi.stubGlobal('fetch', fetchMock);

    await Promise.all([gmailFetch('/a'), gmailFetch('/b'), gmailFetch('/c')]);
    expect(tokenCalls).toBe(1);
  });

  it('refreshes and retries once on a 401', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'stale', expires_in: 3600 }) })
      .mockResolvedValueOnce({ ok: false, status: 401 })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'fresh2', expires_in: 3600 }) })
      .mockResolvedValueOnce({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    const response = await gmailFetch('/messages');
    expect(response!.status).toBe(200);
    const [, init] = fetchMock.mock.calls[3];
    expect(init.headers.Authorization).toBe('Bearer fresh2');
  });

  // The contract is that callers branch on a value. A network that disappears
  // mid-session makes fetch throw, and an escaping rejection wedges the inbox
  // component instead of showing it a failed poll.
  it('returns null when the Gmail call itself throws', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'fresh', expires_in: 3600 }) })
      .mockRejectedValueOnce(new Error('network unreachable'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(gmailFetch('/messages')).resolves.toBeNull();
  });

  it('drops the stored token when the grant is revoked', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: 'invalid_grant' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(gmailFetch('/messages')).resolves.toBeNull();
    expect(secureStore.remove).toHaveBeenCalled();
  });
});

describe('authorize', () => {
  /**
   * Both parameters are load-bearing and silent when lost. Without
   * `prompt=consent` Google withholds the refresh token on any
   * re-authorization, leaving a session that dies in an hour with no error to
   * explain it; without S256 the PKCE exchange is not the one this client is
   * registered for.
   *
   * The client id is read at module load, so the module is re-imported here
   * with one stubbed in — the project has none configured yet.
   */
  it('asks for consent and PKCE S256 in the authorization URL', async () => {
    vi.stubEnv('VITE_GOOGLE_ANDROID_CLIENT_ID', 'test-android-client-id');
    vi.resetModules();

    const { authorize } = await import('../../services/gmailAuth');
    // Never resolves: the consent flow waits for a callback that never arrives.
    void authorize();

    const { Browser } = await import('@capacitor/browser');
    await vi.waitFor(() => expect(Browser.open).toHaveBeenCalled());

    const { url } = vi.mocked(Browser.open).mock.calls[0][0] as { url: string };
    expect(url).toContain('prompt=consent');
    expect(url).toContain('code_challenge_method=S256');
    const state = new URL(url).searchParams.get('state');
    expect(state).toBeTruthy();
    expect(state!.length).toBeGreaterThanOrEqual(16);

    vi.unstubAllEnvs();
  });

  it('ignores callbacks with a missing or mismatched state parameter', async () => {
    vi.stubEnv('VITE_GOOGLE_ANDROID_CLIENT_ID', 'test-android-client-id');
    vi.resetModules();

    let urlListener: ((event: { url: string }) => void) | undefined;
    const { App } = await import('@capacitor/app');
    vi.mocked(App.addListener).mockImplementationOnce((async (_event: string, cb: (event: { url: string }) => void) => {
      urlListener = cb;
      return { remove: vi.fn().mockResolvedValue(undefined) };
    }) as never);

    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return {
          ok: true,
          json: async () => ({
            access_token: 'valid-access',
            refresh_token: 'valid-refresh',
            expires_in: 3600,
          }),
        };
      }
      if (String(url).endsWith('/profile')) {
        return { ok: true, json: async () => ({ emailAddress: 'me@example.com' }) };
      }
      return { ok: false, status: 404 };
    });
    vi.stubGlobal('fetch', fetchMock);

    const mod = await import('../../services/gmailAuth');
    const authPromise = mod.authorize('me');

    const { Browser } = await import('@capacitor/browser');
    await vi.waitFor(() => expect(Browser.open).toHaveBeenCalled());

    const { url } = vi.mocked(Browser.open).mock.calls[0][0] as { url: string };
    const expectedState = new URL(url).searchParams.get('state');
    expect(expectedState).toBeTruthy();

    // Spoofed callbacks without state or with a wrong state must be ignored.
    urlListener?.({ url: 'com.aswinmanohar.cashflow:/oauth2redirect?code=evil-code' });
    urlListener?.({ url: 'com.aswinmanohar.cashflow:/oauth2redirect?code=evil-code&state=wrong-state' });
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();

    // Legitimate callback with the matching state still succeeds.
    urlListener?.({
      url: `com.aswinmanohar.cashflow:/oauth2redirect?code=legit-code&state=${expectedState}`,
    });
    await expect(authPromise).resolves.toBe(true);

    const tokenCall = fetchMock.mock.calls.find(([u]) => String(u).includes('oauth2.googleapis.com/token'));
    expect(String(tokenCall?.[1]?.body ?? '')).toContain('code=legit-code');

    vi.unstubAllEnvs();
  });
});

describe('revoke', () => {
  it('sends the token in a form-encoded POST body and clears the stored token', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    await revoke();

    expect(fetchMock).toHaveBeenCalledWith('https://oauth2.googleapis.com/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'token=stored-refresh-token',
    });
    expect(secureStore.remove).toHaveBeenCalled();
  });
});

describe('multi-account partner support', () => {
  it('stores and reads partner authorization under its own SecureStore key', async () => {
    secureStore.get.mockImplementation(async ({ key }: { key: string }) => ({
      value: key === 'gmail.refresh_token.partner' ? 'partner-refresh' : null,
    }));

    await expect(isAuthorized('me')).resolves.toBe(false);
    await expect(isAuthorized('partner')).resolves.toBe(true);
    expect(secureStore.get).toHaveBeenCalledWith({ key: 'gmail.refresh_token' });
    expect(secureStore.get).toHaveBeenCalledWith({ key: 'gmail.refresh_token.partner' });
  });

  it('requests prompt=consent select_account, saves partner token, and caches connected email', async () => {
    vi.stubEnv('VITE_GOOGLE_ANDROID_CLIENT_ID', 'test-android-client-id');
    vi.resetModules();

    let urlListener: ((event: { url: string }) => void) | undefined;
    const { App } = await import('@capacitor/app');
    vi.mocked(App.addListener).mockImplementationOnce((async (_event: string, cb: (event: { url: string }) => void) => {
      urlListener = cb;
      return { remove: vi.fn().mockResolvedValue(undefined) };
    }) as never);

    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return {
          ok: true,
          json: async () => ({
            access_token: 'partner-access',
            refresh_token: 'partner-refresh-token',
            expires_in: 3600,
          }),
        };
      }
      if (String(url).endsWith('/profile')) {
        return {
          ok: true,
          json: async () => ({ emailAddress: 'wife@example.com' }),
        };
      }
      return { ok: false, status: 404 };
    });
    vi.stubGlobal('fetch', fetchMock);

    const mod = await import('../../services/gmailAuth');
    const authPromise = mod.authorize('partner');

    const { Browser } = await import('@capacitor/browser');
    await vi.waitFor(() => expect(Browser.open).toHaveBeenCalled());

    const { url } = vi.mocked(Browser.open).mock.calls[0][0] as { url: string };
    const authUrl = new URL(url);
    expect(authUrl.searchParams.get('prompt')).toBe('consent select_account');
    const state = authUrl.searchParams.get('state');
    expect(state).toBeTruthy();

    urlListener?.({
      url: `com.aswinmanohar.cashflow:/oauth2redirect?code=partner-code&state=${state}`,
    });
    await expect(authPromise).resolves.toBe(true);

    expect(secureStore.set).toHaveBeenCalledWith({
      key: 'gmail.refresh_token.partner',
      value: 'partner-refresh-token',
    });
    expect(mod.readConnectedEmail('partner')).toBe('wife@example.com');
    expect(mod.readConnectedEmail('me')).toBeNull();

    vi.unstubAllEnvs();
  });

  it('refreshes me and partner tokens independently without colliding', async () => {
    secureStore.get.mockImplementation(async ({ key }: { key: string }) => ({
      value: key === 'gmail.refresh_token.partner' ? 'partner-rt' : 'me-rt',
    }));

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes('oauth2.googleapis.com/token')) {
        const body = String(init?.body ?? '');
        const token = body.includes('partner-rt') ? 'access-partner' : 'access-me';
        return { ok: true, json: async () => ({ access_token: token, expires_in: 3600 }) };
      }
      return { ok: true, status: 200 };
    });
    vi.stubGlobal('fetch', fetchMock);

    await gmailFetch('/messages', 'me');
    await gmailFetch('/messages', 'partner');

    const gmailCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes('gmail.googleapis.com'),
    );
    expect((gmailCalls[0][1]?.headers as Record<string, string>).Authorization).toBe(
      'Bearer access-me',
    );
    expect((gmailCalls[1][1]?.headers as Record<string, string>).Authorization).toBe(
      'Bearer access-partner',
    );
  });

  it('revokes partner independently and clears only partner email and token', async () => {
    localStorage.setItem('gmail.email.me', 'me@example.com');
    localStorage.setItem('gmail.email.partner', 'wife@example.com');
    secureStore.get.mockImplementation(async ({ key }: { key: string }) => ({
      value: key === 'gmail.refresh_token.partner' ? 'partner-rt' : 'me-rt',
    }));
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));

    await revoke('partner');

    expect(secureStore.remove).toHaveBeenCalledWith({ key: 'gmail.refresh_token.partner' });
    expect(secureStore.remove).not.toHaveBeenCalledWith({ key: 'gmail.refresh_token' });
    expect(readConnectedEmail('partner')).toBeNull();
    expect(readConnectedEmail('me')).toBe('me@example.com');
  });

  it('fetches and persists connected email via fetchConnectedEmail', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'fresh', expires_in: 3600 }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ emailAddress: 'me@example.com' }) });
    vi.stubGlobal('fetch', fetchMock);

    await expect(fetchConnectedEmail('me')).resolves.toBe('me@example.com');
    expect(readConnectedEmail('me')).toBe('me@example.com');
  });
});

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ErrorResponse } from 'oidc-client-ts';
import { apiFetch, ApiRequestError } from '../api/client';

// ── mocks ──────────────────────────────────────────────────────────────────

const mockGetUser = vi.fn();
const mockRemoveUser = vi.fn();
const mockSigninSilent = vi.fn();

// The real oidc.ts runs (its shared ensureFreshUser is under test); only the
// UserManager it builds is replaced.
vi.mock('oidc-client-ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('oidc-client-ts')>()),
  UserManager: class {
    getUser = mockGetUser;
    removeUser = mockRemoveUser;
    signinSilent = mockSigninSilent;
  },
  WebStorageStateStore: class {},
}));

vi.mock('../lib/device', () => ({ isInstalledPhoneApp: () => false }));

vi.mock('../auth/config', () => ({
  getPublicConfig: () => ({
    apiBaseUrl: 'https://api.example.com',
    cognitoAuthority: 'https://cognito.example.com',
    cognitoClientId: 'test-client-id',
    appOrigin: 'https://app.example.com',
  }),
  // These tests cover the real Cognito path; the local dev bypass is off.
  isDevAuthBypass: () => false,
}));

// ── helpers ─────────────────────────────────────────────────────────────────

function makeUser(
  overrides?: Partial<{ expired: boolean; access_token: string; expires_in: number }>,
) {
  return {
    expired: false,
    access_token: 'test-access-token',
    profile: { email: 'user@test.com', sub: 'sub-123' },
    ...overrides,
  };
}

// ── tests ───────────────────────────────────────────────────────────────────

describe('apiFetch', () => {
  const mockFetch = vi.fn();
  let originalFetch: typeof global.fetch;
  let originalLocation: Location;

  beforeEach(() => {
    vi.resetAllMocks();

    originalFetch = global.fetch;
    global.fetch = mockFetch;

    // Replace window.location with a writable stub so we can observe
    // window.location.href assignments without triggering jsdom navigation.
    originalLocation = window.location;
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: { href: '' },
    });
  });

  afterEach(() => {
    global.fetch = originalFetch;
    Object.defineProperty(window, 'location', {
      configurable: true,
      writable: true,
      value: originalLocation,
    });
  });

  it('attaches Bearer token when request URL matches the API origin', async () => {
    mockGetUser.mockResolvedValue(makeUser());
    mockFetch.mockResolvedValue(new Response('{}', { status: 200 }));

    await apiFetch('https://api.example.com/uploads');

    expect(mockFetch).toHaveBeenCalledOnce();
    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const authHeader = (init.headers as Headers).get('Authorization');
    expect(authHeader).toBe('Bearer test-access-token');
  });

  it('does not attach token when request URL origin differs from API origin', async () => {
    mockGetUser.mockResolvedValue(makeUser());
    mockFetch.mockResolvedValue(new Response('{}', { status: 200 }));

    await apiFetch('https://other.example.com/resource');

    expect(mockFetch).toHaveBeenCalledOnce();
    const [, init] = mockFetch.mock.calls[0] as [string, RequestInit];
    const authHeader = (init.headers as Headers).get('Authorization');
    expect(authHeader).toBeNull();
  });

  function authHeaderOf(call: number): string | null {
    const [, init] = mockFetch.mock.calls[call] as [string, RequestInit];
    return (init.headers as Headers).get('Authorization');
  }

  it('does not attach an expired token when renewal fails offline', async () => {
    mockGetUser.mockResolvedValue(makeUser({ expired: true }));
    mockSigninSilent.mockRejectedValue(new TypeError('Failed to fetch'));
    mockFetch.mockResolvedValue(new Response('{}', { status: 200 }));

    await apiFetch('https://api.example.com/uploads');

    expect(authHeaderOf(0)).toBeNull();
  });

  it('renews an expired user before the request and sends the new token', async () => {
    mockGetUser.mockResolvedValue(makeUser({ expired: true, access_token: 'old' }));
    mockSigninSilent.mockResolvedValue(makeUser({ access_token: 'renewed' }));
    mockFetch.mockResolvedValue(new Response('{}', { status: 200 }));

    await apiFetch('https://api.example.com/uploads');

    expect(mockSigninSilent).toHaveBeenCalledOnce();
    expect(authHeaderOf(0)).toBe('Bearer renewed');
  });

  it('renews a user whose token expires within five minutes', async () => {
    mockGetUser.mockResolvedValue(makeUser({ expires_in: 60, access_token: 'old' }));
    mockSigninSilent.mockResolvedValue(makeUser({ access_token: 'renewed' }));
    mockFetch.mockResolvedValue(new Response('{}', { status: 200 }));

    await apiFetch('https://api.example.com/uploads');

    expect(authHeaderOf(0)).toBe('Bearer renewed');
  });

  it('shares one renewal between concurrent requests', async () => {
    mockGetUser.mockResolvedValue(makeUser({ expired: true, access_token: 'old' }));
    let resolveRenewal: (user: unknown) => void = () => {};
    mockSigninSilent.mockReturnValue(new Promise((r) => { resolveRenewal = r; }));
    mockFetch.mockImplementation(async () => new Response('{}', { status: 200 }));

    const both = Promise.all([
      apiFetch('https://api.example.com/a'),
      apiFetch('https://api.example.com/b'),
    ]);
    await new Promise((r) => setTimeout(r, 0));
    resolveRenewal(makeUser({ access_token: 'renewed' }));
    await both;

    expect(mockSigninSilent).toHaveBeenCalledOnce();
    expect(authHeaderOf(0)).toBe('Bearer renewed');
    expect(authHeaderOf(1)).toBe('Bearer renewed');
  });

  it('renews and retries once after a 401, keeping the session', async () => {
    mockGetUser.mockResolvedValue(makeUser({ access_token: 'stale' }));
    mockSigninSilent.mockResolvedValue(makeUser({ access_token: 'renewed' }));
    mockFetch
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));

    const response = await apiFetch('https://api.example.com/uploads');

    expect(response.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(authHeaderOf(1)).toBe('Bearer renewed');
    expect(mockRemoveUser).not.toHaveBeenCalled();
    expect((window.location as { href: string }).href).toBe('');
  });

  it('clears session and redirects to /signin when the retry is still 401', async () => {
    mockGetUser.mockResolvedValue(makeUser({ access_token: 'stale' }));
    mockSigninSilent.mockResolvedValue(makeUser({ access_token: 'renewed' }));
    mockRemoveUser.mockResolvedValue(undefined);
    mockFetch.mockImplementation(async () => new Response('Unauthorized', { status: 401 }));

    await expect(apiFetch('https://api.example.com/uploads')).rejects.toBeInstanceOf(
      ApiRequestError,
    );

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockRemoveUser).toHaveBeenCalled();
    expect((window.location as { href: string }).href).toBe('/signin/');
  });

  it('clears session and redirects when the renewal after a 401 is rejected', async () => {
    mockGetUser.mockResolvedValue(makeUser({ access_token: 'stale' }));
    mockSigninSilent.mockRejectedValue(new ErrorResponse({ error: 'invalid_grant' }));
    mockRemoveUser.mockResolvedValue(undefined);
    mockFetch.mockResolvedValue(new Response('Unauthorized', { status: 401 }));

    await expect(apiFetch('https://api.example.com/uploads')).rejects.toBeInstanceOf(
      ApiRequestError,
    );

    expect(mockFetch).toHaveBeenCalledOnce();
    expect(mockRemoveUser).toHaveBeenCalled();
    expect((window.location as { href: string }).href).toBe('/signin/');
  });

  it('keeps the session when the renewal after a 401 fails on the network', async () => {
    mockGetUser.mockResolvedValue(makeUser({ access_token: 'stale' }));
    mockSigninSilent.mockRejectedValue(new TypeError('Failed to fetch'));
    mockFetch.mockResolvedValue(new Response('Unauthorized', { status: 401 }));

    await expect(apiFetch('https://api.example.com/uploads')).rejects.toBeInstanceOf(
      ApiRequestError,
    );

    expect(mockRemoveUser).not.toHaveBeenCalled();
    expect((window.location as { href: string }).href).toBe('');
  });

  it('does not renew or retry a 401 from a non-API origin', async () => {
    mockGetUser.mockResolvedValue(makeUser());
    mockFetch.mockResolvedValue(new Response('Unauthorized', { status: 401 }));

    await expect(apiFetch('https://other.example.com/x')).rejects.toBeInstanceOf(
      ApiRequestError,
    );

    expect(mockSigninSilent).not.toHaveBeenCalled();
    expect(mockFetch).toHaveBeenCalledOnce();
  });

  it('throws ApiRequestError for non-401 error responses', async () => {
    mockGetUser.mockResolvedValue(makeUser());
    mockFetch.mockResolvedValue(
      new Response('{"error":{"code":"NOT_FOUND","message":"Not found."}}', {
        status: 404,
      }),
    );

    const err = await apiFetch('https://api.example.com/uploads/missing').catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ApiRequestError);
    expect((err as ApiRequestError).status).toBe(404);
  });

  it('returns the Response on a successful request', async () => {
    mockGetUser.mockResolvedValue(makeUser());
    const mockResponse = new Response('{"ok":true}', { status: 200 });
    mockFetch.mockResolvedValue(mockResponse);

    const response = await apiFetch('https://api.example.com/uploads');
    expect(response.status).toBe(200);
  });
});

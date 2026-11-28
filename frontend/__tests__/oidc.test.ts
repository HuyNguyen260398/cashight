// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── mocks ──────────────────────────────────────────────────────────────────

const mockSigninRedirect = vi.fn();
const mockSignoutRedirect = vi.fn();

class MockUserManager {
  signinRedirect = mockSigninRedirect;
  signoutRedirect = mockSignoutRedirect;
  settings: { post_logout_redirect_uri?: string };

  constructor(args: { post_logout_redirect_uri?: string }) {
    this.settings = { post_logout_redirect_uri: args.post_logout_redirect_uri };
  }
}

vi.mock('oidc-client-ts', () => ({
  UserManager: MockUserManager,
  WebStorageStateStore: vi.fn(),
}));

const mockIsInstalledPhoneApp = vi.fn(() => false);
vi.mock('../lib/device', () => ({
  isInstalledPhoneApp: () => mockIsInstalledPhoneApp(),
}));

vi.mock('../auth/config', () => ({
  getPublicConfig: () => ({
    apiBaseUrl: 'https://api.example.com',
    cognitoAuthority: 'https://cognito.example.com',
    cognitoClientId: 'test-client-id',
    appOrigin: 'https://app.example.com',
  }),
}));

// Node's experimental global localStorage shadows jsdom's and is unusable
// without --localstorage-file, so install in-memory Storage objects.
class MemoryStorage {
  private map = new Map<string, string>();
  get length() { return this.map.size; }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, String(v)); }
  removeItem(k: string) { this.map.delete(k); }
  clear() { this.map.clear(); }
}

function installStorages() {
  for (const name of ['localStorage', 'sessionStorage']) {
    Object.defineProperty(window, name, { configurable: true, value: new MemoryStorage() });
  }
}

describe('signOut', () => {
  beforeEach(() => {
    installStorages();
    vi.clearAllMocks();
    vi.resetModules();
  });

  it('passes client_id and logout_uri so Cognito accepts the /logout redirect', async () => {
    // Cognito's /logout endpoint ignores the OIDC-standard id_token_hint /
    // post_logout_redirect_uri params that oidc-client-ts sends by default,
    // and instead requires its own client_id + logout_uri pair (logout_uri
    // matched against the app client's Allowed sign-out URLs). Without both
    // forced through explicitly, Cognito 400s at its own /error page.
    const { signOut } = await import('../auth/oidc');
    await signOut();

    expect(mockSignoutRedirect).toHaveBeenCalledWith({
      extraQueryParams: {
        client_id: 'test-client-id',
        logout_uri: 'https://app.example.com/signin/',
      },
    });
  });
});

const USER_KEY = 'oidc.user:https://cognito.example.com:test-client-id';

describe('session store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    installStorages();
    mockIsInstalledPhoneApp.mockReturnValue(false);
  });

  it('uses localStorage in the installed phone app', async () => {
    mockIsInstalledPhoneApp.mockReturnValue(true);
    const { getOidcManager } = await import('../auth/oidc');
    getOidcManager();
    const { WebStorageStateStore } = await import('oidc-client-ts');
    expect(WebStorageStateStore).toHaveBeenCalledWith({ store: window.localStorage });
  });

  it('uses sessionStorage in the browser', async () => {
    const { getOidcManager } = await import('../auth/oidc');
    getOidcManager();
    const { WebStorageStateStore } = await import('oidc-client-ts');
    expect(WebStorageStateStore).toHaveBeenCalledWith({ store: window.sessionStorage });
  });

  it('migrates an existing sessionStorage sign-in to localStorage when installed', async () => {
    mockIsInstalledPhoneApp.mockReturnValue(true);
    window.sessionStorage.setItem(USER_KEY, '{"a":1}');
    const { getOidcManager } = await import('../auth/oidc');
    getOidcManager();
    expect(window.localStorage.getItem(USER_KEY)).toBe('{"a":1}');
  });

  it('does not migrate in the browser', async () => {
    window.sessionStorage.setItem(USER_KEY, '{"a":1}');
    const { getOidcManager } = await import('../auth/oidc');
    getOidcManager();
    expect(window.localStorage.getItem(USER_KEY)).toBeNull();
  });

  it('signOut clears oidc.user keys from both storages', async () => {
    window.sessionStorage.setItem(USER_KEY, 'x');
    window.localStorage.setItem(USER_KEY, 'y');
    window.localStorage.setItem('other', 'keep');
    // The real manager removes the active user itself during signoutRedirect.
    mockSignoutRedirect.mockImplementation(async () => {
      window.sessionStorage.removeItem(USER_KEY);
    });
    const { signOut } = await import('../auth/oidc');
    await signOut();
    expect(window.sessionStorage.getItem(USER_KEY)).toBeNull();
    expect(window.localStorage.getItem(USER_KEY)).toBeNull();
    expect(window.localStorage.getItem('other')).toBe('keep');
  });

  it('clears only the inactive store before signoutRedirect; the manager removes the active one', async () => {
    mockIsInstalledPhoneApp.mockReturnValue(true);
    window.sessionStorage.setItem(USER_KEY, 'old');
    window.localStorage.setItem(USER_KEY, 'active');
    let activeAtRedirect: string | null = null;
    let inactiveAtRedirect: string | null = 'unset';
    mockSignoutRedirect.mockImplementation(async () => {
      activeAtRedirect = window.localStorage.getItem(USER_KEY);
      inactiveAtRedirect = window.sessionStorage.getItem(USER_KEY);
    });
    const { signOut } = await import('../auth/oidc');
    await signOut();
    expect(activeAtRedirect).toBe('active');
    expect(inactiveAtRedirect).toBeNull();
  });
});

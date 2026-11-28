// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react';
import { ErrorResponse } from 'oidc-client-ts';
import { AuthProvider, useAuth } from '../auth/auth-provider';
import { ProtectedRoute } from '../auth/protected-route';
import { getOidcManager } from '../auth/oidc';
import CallbackPage from '../../app/auth/callback/page';

// ── mocks ──────────────────────────────────────────────────────────────────

const mockReplace = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => '/',
}));

const mockGetUser = vi.fn();
const mockSigninSilent = vi.fn();
const mockRemoveUser = vi.fn();
const mockSigninRedirect = vi.fn();
const mockSignoutRedirect = vi.fn();
const mockSigninRedirectCallback = vi.fn();

const mockManager = {
  getUser: mockGetUser,
  signinSilent: mockSigninSilent,
  removeUser: mockRemoveUser,
  signinRedirect: mockSigninRedirect,
  signoutRedirect: mockSignoutRedirect,
  signinRedirectCallback: mockSigninRedirectCallback,
};

vi.mock('../auth/oidc', () => ({
  getOidcManager: () => mockManager,
}));

// ── helpers ─────────────────────────────────────────────────────────────────

function AuthStatus() {
  const { user, loading } = useAuth();
  if (loading) return <span data-testid="status">loading</span>;
  if (!user) return <span data-testid="status">unauthenticated</span>;
  const email = (user.profile as { email?: string }).email ?? '';
  return <span data-testid="status">{`authenticated:${email}`}</span>;
}

function makeUser(
  overrides?: Partial<{ expired: boolean; access_token: string; expires_in: number }>,
) {
  return {
    expired: false,
    expires_in: 3600,
    access_token: 'access-token',
    profile: { email: 'user@test.com', sub: 'sub-123' },
    ...overrides,
  };
}

// ── AuthProvider ─────────────────────────────────────────────────────────────

describe('AuthProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows loading state while session is being restored', () => {
    // Never resolves — stays in loading state
    mockGetUser.mockReturnValue(new Promise(() => {}));
    render(
      <AuthProvider>
        <AuthStatus />
      </AuthProvider>,
    );
    expect(screen.getByTestId('status').textContent).toBe('loading');
  });

  it('restores an active session from sessionStorage', async () => {
    mockGetUser.mockResolvedValue(makeUser());
    render(
      <AuthProvider>
        <AuthStatus />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('status').textContent).toBe(
        'authenticated:user@test.com',
      ),
    );
    expect(mockSigninSilent).not.toHaveBeenCalled();
  });

  it('shows unauthenticated when no session exists', async () => {
    mockGetUser.mockResolvedValue(null);
    render(
      <AuthProvider>
        <AuthStatus />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('status').textContent).toBe('unauthenticated'),
    );
  });

  it('silently renews an expired token', async () => {
    const renewedUser = makeUser({ access_token: 'new-token' });
    mockGetUser.mockResolvedValue(makeUser({ expired: true }));
    mockSigninSilent.mockResolvedValue(renewedUser);
    render(
      <AuthProvider>
        <AuthStatus />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('status').textContent).toBe(
        'authenticated:user@test.com',
      ),
    );
    expect(mockSigninSilent).toHaveBeenCalledOnce();
  });

  it('clears session and shows unauthenticated when silent renewal fails', async () => {
    mockGetUser.mockResolvedValue(makeUser({ expired: true }));
    mockSigninSilent.mockRejectedValue(new ErrorResponse({ error: 'invalid_grant' }));
    mockRemoveUser.mockResolvedValue(undefined);
    render(
      <AuthProvider>
        <AuthStatus />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('status').textContent).toBe('unauthenticated'),
    );
    expect(mockRemoveUser).toHaveBeenCalledOnce();
  });

  it('calls signoutRedirect when a component triggers OIDC logout', async () => {
    mockGetUser.mockResolvedValue(makeUser());
    mockSignoutRedirect.mockResolvedValue(undefined);

    function SignOutButton() {
      function handleSignOut() {
        const manager = getOidcManager();
        void manager.signoutRedirect();
      }
      return <button onClick={handleSignOut}>Sign out</button>;
    }

    render(
      <AuthProvider>
        <SignOutButton />
      </AuthProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(mockSignoutRedirect).toHaveBeenCalledOnce());
  });
});

describe('AuthProvider resume refresh', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => {
    cleanup();
  });

  async function mountAndResume(user: ReturnType<typeof makeUser>) {
    mockGetUser.mockResolvedValue(user);
    render(
      <AuthProvider>
        <AuthStatus />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId('status').textContent).toBe('authenticated:user@test.com'),
    );
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }

  it('renews once on resume when the token expires in under 5 minutes', async () => {
    mockSigninSilent.mockResolvedValue(makeUser({ access_token: 'new' }));
    await mountAndResume(makeUser({ expires_in: 120 }));
    await waitFor(() => expect(mockSigninSilent).toHaveBeenCalledOnce());
  });

  it('does not renew on resume when the token is fresh', async () => {
    await mountAndResume(makeUser({ expires_in: 3600 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(mockSigninSilent).not.toHaveBeenCalled();
  });

  it('keeps the stored user when renewal fails on resume because the network is down', async () => {
    mockSigninSilent.mockRejectedValue(new TypeError('Failed to fetch'));
    await mountAndResume(makeUser({ expires_in: 120 }));
    await waitFor(() => expect(mockSigninSilent).toHaveBeenCalledOnce());
    await new Promise((r) => setTimeout(r, 20));
    expect(mockRemoveUser).not.toHaveBeenCalled();
    expect(screen.getByTestId('status').textContent).toBe('authenticated:user@test.com');
  });

  it('keeps the stored user when an expired session is restored offline', async () => {
    mockGetUser.mockResolvedValue(makeUser({ expired: true }));
    mockSigninSilent.mockRejectedValue(new TypeError('Failed to fetch'));
    render(
      <AuthProvider>
        <AuthStatus />
      </AuthProvider>,
    );
    await waitFor(() => expect(mockSigninSilent).toHaveBeenCalledOnce());
    await new Promise((r) => setTimeout(r, 20));
    expect(mockRemoveUser).not.toHaveBeenCalled();
    expect(screen.getByTestId('status').textContent).toBe('authenticated:user@test.com');
  });

  it('removes the user and signs out of context when renewal fails on resume', async () => {
    mockSigninSilent.mockRejectedValue(new ErrorResponse({ error: 'invalid_grant' }));
    mockRemoveUser.mockResolvedValue(undefined);
    await mountAndResume(makeUser({ expires_in: 120 }));
    await waitFor(() => expect(mockRemoveUser).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByTestId('status').textContent).toBe('unauthenticated'),
    );
  });
});

// ── ProtectedRoute ───────────────────────────────────────────────────────────

describe('ProtectedRoute', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('redirects to /signin when unauthenticated', async () => {
    mockGetUser.mockResolvedValue(null);
    render(
      <AuthProvider>
        <ProtectedRoute>
          <span>protected content</span>
        </ProtectedRoute>
      </AuthProvider>,
    );
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/signin/'));
    expect(screen.queryByText('protected content')).toBeNull();
  });

  it('renders children when authenticated', async () => {
    mockGetUser.mockResolvedValue(makeUser());
    render(
      <AuthProvider>
        <ProtectedRoute>
          <span>protected content</span>
        </ProtectedRoute>
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText('protected content')).toBeDefined(),
    );
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

// ── AuthCallbackPage ─────────────────────────────────────────────────────────

describe('AuthCallbackPage', () => {
  // AuthCallbackPage uses a full navigation (window.location.href), not
  // router.replace, because AuthProvider only restores the session on mount
  // and is mounted once at the root layout — a client-side route change would
  // leave it holding a stale unauthenticated state.
  const originalLocation = window.location;

  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, href: '' },
    });
  });

  afterEach(() => {
    cleanup();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: originalLocation,
    });
  });

  it('calls signinRedirectCallback and redirects to Cost Explorer on success', async () => {
    mockSigninRedirectCallback.mockResolvedValue(undefined);
    render(<CallbackPage />);
    await waitFor(() => expect(window.location.href).toBe('/aws/cost-explorer/'));
    expect(mockSigninRedirectCallback).toHaveBeenCalledOnce();
  });

  it('returns to Cost Explorer only when the callback state contains the exact allowlisted route', async () => {
    mockSigninRedirectCallback.mockResolvedValue({
      state: { returnTo: '/aws/cost-explorer/' },
    });
    const first = render(<CallbackPage />);
    await waitFor(() =>
      expect(window.location.href).toBe('/aws/cost-explorer/'),
    );

    first.unmount();
    window.location.href = '';
    mockSigninRedirectCallback.mockResolvedValue({
      state: { returnTo: 'https://attacker.example/callback' },
    });
    render(<CallbackPage />);
    await waitFor(() => expect(window.location.href).toBe('/aws/cost-explorer/'));
  });

  it('redirects to /signin?error=callback when callback fails', async () => {
    mockSigninRedirectCallback.mockRejectedValue(new Error('callback error'));
    render(<CallbackPage />);
    await waitFor(() =>
      expect(window.location.href).toBe('/signin/?error=callback'),
    );
  });
});

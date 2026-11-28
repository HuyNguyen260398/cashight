'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { ErrorResponse, type User } from 'oidc-client-ts';
import { isDevAuthBypass } from './config';
import { getOidcManager } from './oidc';

interface AuthState {
  user: User | null;
  loading: boolean;
}

const RESUME_REFRESH_SECONDS = 300;

const AuthContext = createContext<AuthState>({ user: null, loading: true });

/**
 * Stand-in session for `pnpm dev:local`, where the local API synthesizes
 * claims and there is no Cognito to sign in to. Only the fields the app reads
 * are populated; `apiFetch` sends no Authorization header under the bypass,
 * and the local server ignores it either way.
 */
const DEV_BYPASS_USER = {
  access_token: '',
  expired: false,
  profile: { sub: 'local-dev-user', email: 'local@dev.invalid' },
} as unknown as User;

/**
 * Wraps the app and restores the OIDC session from sessionStorage on mount.
 * If the stored user is expired it attempts a silent renewal; on failure the
 * session is cleared and the user is treated as unauthenticated.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  // Under the local bypass the session is known up front, so it seeds the
  // initial state rather than being set from the effect — no extra render,
  // and no flash of the unauthenticated redirect.
  const [state, setState] = useState<AuthState>(() =>
    isDevAuthBypass()
      ? { user: DEV_BYPASS_USER, loading: false }
      : { user: null, loading: true },
  );

  useEffect(() => {
    if (isDevAuthBypass()) return;

    const manager = getOidcManager();

    // Renew an expired user, or drop the session when renewal fails.
    async function renewOrRemove(user: User | null, force = false): Promise<User | null> {
      if (!user || !(force || user.expired)) return user;
      try {
        return await manager.signinSilent();
      } catch (error) {
        // Only an OIDC error response (e.g. invalid_grant) means the refresh
        // token is dead. Network failures keep the remembered sign-in so a
        // phone waking up offline does not force a fresh sign-in.
        if (error instanceof ErrorResponse) {
          await manager.removeUser();
          return null;
        }
        return user;
      }
    }

    async function restoreSession() {
      try {
        const user = await renewOrRemove(await manager.getUser());
        setState({ user: user ?? null, loading: false });
      } catch {
        setState({ user: null, loading: false });
      }
    }

    // A phone app suspended for hours resumes with a stale access token;
    // refresh it before the first request 401s.
    async function refreshOnResume() {
      if (document.visibilityState !== 'visible') return;
      try {
        const current = await manager.getUser();
        if (!current) return;
        if ((current.expires_in ?? Infinity) >= RESUME_REFRESH_SECONDS) return;
        const user = await renewOrRemove(current, true);
        setState({ user, loading: false });
      } catch {
        setState({ user: null, loading: false });
      }
    }

    function onVisibilityChange() {
      void refreshOnResume();
    }

    void restoreSession();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  return useContext(AuthContext);
}

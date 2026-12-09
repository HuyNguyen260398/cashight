'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { type User } from 'oidc-client-ts';
import { isDevAuthBypass } from './config';
import { ensureFreshUser } from './oidc';

interface AuthState {
  user: User | null;
  loading: boolean;
}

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
 * Wraps the app and restores the OIDC session on mount and on resume. Both
 * go through the shared `ensureFreshUser()`, which renews an expired or
 * nearly expired token and clears the session only when Cognito rejects the
 * renewal (a network failure keeps the remembered sign-in).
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

    async function syncSession() {
      try {
        const user = await ensureFreshUser();
        setState({ user, loading: false });
      } catch {
        setState({ user: null, loading: false });
      }
    }

    // A phone app suspended for hours resumes with a stale access token;
    // refresh it before the first request 401s. API requests share the same
    // in-flight renewal, so a tap right after resume does not race it.
    function refreshOnResume() {
      if (document.visibilityState !== 'visible') return;
      void syncSession();
    }

    function onVisibilityChange() {
      refreshOnResume();
    }

    void syncSession();
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  return <AuthContext.Provider value={state}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  return useContext(AuthContext);
}

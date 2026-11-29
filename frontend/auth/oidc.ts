import { ErrorResponse, UserManager, WebStorageStateStore, type User } from 'oidc-client-ts';
import { getPublicConfig } from './config';
import { isInstalledPhoneApp } from '../lib/device';

let _manager: UserManager | null = null;

const USER_KEY_PREFIX = 'oidc.user:';

/**
 * The installed phone app remembers the sign-in (localStorage); the desktop
 * and phone browser keep it per tab (sessionStorage).
 */
export function sessionStore(): Storage {
  return isInstalledPhoneApp() ? window.localStorage : window.sessionStorage;
}

function userKeys(store: Storage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key?.startsWith(USER_KEY_PREFIX)) keys.push(key);
  }
  return keys;
}

/** Carry a sign-in made before installing over to localStorage, once. */
function migrateSessionToLocal(): void {
  if (!isInstalledPhoneApp()) return;
  for (const key of userKeys(window.sessionStorage)) {
    const value = window.sessionStorage.getItem(key);
    if (value !== null && window.localStorage.getItem(key) === null) {
      window.localStorage.setItem(key, value);
    }
  }
}

/**
 * Return the singleton OIDC UserManager configured for Cognito PKCE.
 * Must only be called in a browser context (e.g. inside useEffect or a
 * click handler) — throws if called during SSR.
 */
export function getOidcManager(): UserManager {
  if (typeof window === 'undefined') {
    throw new Error('getOidcManager must only be called in a browser context');
  }

  if (_manager) return _manager;

  const config = getPublicConfig();
  migrateSessionToLocal();

  _manager = new UserManager({
    authority: config.cognitoAuthority,
    client_id: config.cognitoClientId,
    redirect_uri: `${config.appOrigin}/auth/callback/`,
    post_logout_redirect_uri: `${config.appOrigin}/signin/`,
    response_type: 'code',
    scope: 'openid email profile cashight/read cashight/write',
    userStore: new WebStorageStateStore({ store: sessionStore() }),
    // Disable automatic silent renewal — we refresh explicitly before expiry
    // in AuthProvider using signinSilent().
    automaticSilentRenew: false,
  });

  return _manager;
}

/** Renew a token that has less than this many seconds left. */
export const REFRESH_WINDOW_SECONDS = 300;

let _renewal: Promise<User | null> | null = null;

function needsRenewal(user: User): boolean {
  return user.expired === true || (user.expires_in ?? Infinity) < REFRESH_WINDOW_SECONDS;
}

async function renew(manager: UserManager, stored: User): Promise<User | null> {
  try {
    return (await manager.signinSilent()) ?? stored;
  } catch (error) {
    // Only an OIDC error response (e.g. invalid_grant) means the refresh
    // token is dead. Network failures keep the remembered sign-in so a phone
    // waking up offline does not force a fresh sign-in.
    if (error instanceof ErrorResponse) {
      await manager.removeUser();
      return null;
    }
    return stored;
  }
}

export interface EnsureFreshUserOptions {
  /**
   * Renew even when the stored token looks valid — the API rejected it. When
   * `rejectedToken` is given, the renewal is skipped if the stored token has
   * already changed (another caller renewed it in the meantime).
   */
  force?: boolean;
  rejectedToken?: string | null;
}

/**
 * Return a user whose access token is good for at least a few minutes.
 *
 * Renews with `signinSilent()` when the stored user is expired or about to
 * be; concurrent callers share one renewal. The user is removed only when
 * Cognito rejects the refresh (`ErrorResponse`); on a network failure the
 * stored user is returned unchanged. Returns null when there is no session.
 */
export async function ensureFreshUser(
  options: EnsureFreshUserOptions = {},
): Promise<User | null> {
  if (_renewal) return _renewal;
  const manager = getOidcManager();
  const stored = await manager.getUser();
  if (_renewal) return _renewal;
  if (!stored) return null;
  const forced =
    options.force === true &&
    (options.rejectedToken == null || stored.access_token === options.rejectedToken);
  if (!forced && !needsRenewal(stored)) return stored;
  _renewal = renew(manager, stored).finally(() => {
    _renewal = null;
  });
  return _renewal;
}

/**
 * Sign out via Cognito's hosted-UI logout endpoint.
 *
 * Cognito's /logout is not a spec OIDC end_session_endpoint: it ignores
 * `id_token_hint` and `post_logout_redirect_uri` entirely and instead
 * requires its own `client_id` + `logout_uri` pair, with `logout_uri`
 * matched against the app client's Allowed sign-out URLs (see
 * https://docs.aws.amazon.com/cognito/latest/developerguide/logout-endpoint.html).
 * oidc-client-ts only ever sends the OIDC-standard param names — and even
 * auto-fills `client_id` solely for the case where `id_token_hint` is
 * absent — so both required params have to be forced through
 * extraQueryParams here, or Cognito 400s at its own /error page.
 */
export async function signOut(): Promise<void> {
  const manager = getOidcManager();
  const config = getPublicConfig();
  // signoutRedirect reads the user for id_token_hint and then removes it from
  // the active store itself, so only the inactive store is cleared here.
  const active = sessionStore();
  const inactive = active === window.localStorage ? window.sessionStorage : window.localStorage;
  for (const key of userKeys(inactive)) inactive.removeItem(key);
  await manager.signoutRedirect({
    extraQueryParams: {
      client_id: config.cognitoClientId,
      logout_uri: manager.settings.post_logout_redirect_uri ?? '',
    },
  });
}

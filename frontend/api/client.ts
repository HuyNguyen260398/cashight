import { ensureFreshUser, getOidcManager } from '../auth/oidc';
import { getPublicConfig, isDevAuthBypass } from '../auth/config';

/**
 * Thrown for any non-2xx response from the API (including 401).
 */
export class ApiRequestError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: unknown,
  ) {
    super(`API request failed with status ${status}`);
    this.name = 'ApiRequestError';
  }
}

/**
 * Return true when `url` is on the same origin as NEXT_PUBLIC_API_BASE_URL.
 * Tokens should only be forwarded to the API — never to third-party origins.
 */
function isApiOrigin(url: string): boolean {
  try {
    const { apiBaseUrl } = getPublicConfig();
    return new URL(url).origin === new URL(apiBaseUrl).origin;
  } catch {
    return false;
  }
}

/** Outcome of asking for a usable token. `signedOut` means there is no session left. */
interface TokenResult {
  token: string | null;
  signedOut: boolean;
}

/**
 * Return the current access token, renewing it first when it is expired or
 * about to expire. The token is null when there is none or it is still
 * expired (renewal failed offline).
 */
async function getAccessToken(
  options: { force?: boolean; rejectedToken?: string | null } = {},
): Promise<TokenResult> {
  try {
    const user = await ensureFreshUser(options);
    if (!user) return { token: null, signedOut: true };
    return { token: user.expired ? null : user.access_token, signedOut: false };
  } catch {
    return { token: null, signedOut: false };
  }
}

/** Remove the local session and send the browser to /signin. */
async function clearSessionAndRedirect(): Promise<void> {
  try {
    const manager = getOidcManager();
    await manager.removeUser();
  } catch {
    // ignore — we always redirect
  }
  window.location.href = '/signin/';
}

/**
 * Fetch wrapper that:
 * - Attaches `Authorization: Bearer <token>` only for requests to the API origin,
 *   renewing the token first when it is expired or about to expire.
 * - On a 401 from the API, renews the token once and retries the request once.
 *   The session is cleared (and the browser sent to /signin) only when the
 *   retry is still 401 or Cognito rejects the renewal; a renewal that fails
 *   on the network keeps the remembered sign-in.
 * - Throws `ApiRequestError` for all non-2xx responses.
 * - Returns the raw `Response` on success (supports streaming).
 */
export async function apiFetch(
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  // No OIDC manager exists under the local bypass; the dev API synthesizes
  // claims and ignores the Authorization header entirely.
  const authenticated = isApiOrigin(url) && !isDevAuthBypass();

  const send = (token: string | null) => {
    const headers = new Headers(init.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    return fetch(url, { ...init, headers });
  };

  const sent = authenticated ? (await getAccessToken()).token : null;
  let response = await send(sent);

  if (response.status === 401 && authenticated) {
    const renewed = await getAccessToken({ force: true, rejectedToken: sent });
    if (renewed.signedOut) {
      await clearSessionAndRedirect();
      throw new ApiRequestError(401, null);
    }
    if (!renewed.token || renewed.token === sent) {
      // The renewal failed on the network: keep the session, report the 401.
      throw new ApiRequestError(401, null);
    }
    response = await send(renewed.token);
  }

  if (response.status === 401) {
    await clearSessionAndRedirect();
    throw new ApiRequestError(401, null);
  }

  if (!response.ok) {
    let body: unknown;
    try {
      body = await response.clone().json();
    } catch {
      body = await response.text();
    }
    throw new ApiRequestError(response.status, body);
  }

  return response;
}

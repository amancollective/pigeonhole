// Signing in with Google and Microsoft (OAuth 2.0, authorization code flow), and keeping
// the access token fresh. You register your own app with each, and give Pigeonhole its
// client id and secret; see the README.
import { request } from './http.js';
import { ProviderError } from './shape.js';

export const PROVIDERS = {
  gmail: {
    label: 'Google',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scopes: ['https://www.googleapis.com/auth/gmail.modify', 'openid', 'email'],
    extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
  },
  microsoft: {
    label: 'Microsoft',
    authorize: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize',
    token: 'https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token',
    scopes: ['offline_access', 'https://graph.microsoft.com/Mail.ReadWrite', 'https://graph.microsoft.com/Mail.Send', 'https://graph.microsoft.com/User.Read'],
    extra: { prompt: 'select_account' },
  },
};

const tenant = (u, cfg) => u.replace('{tenant}', encodeURIComponent(cfg.tenant || 'common'));

/** The address to send someone to, to connect an account. */
export function authorizeUrl(kind, cfg, { state, redirectUri, loginHint }) {
  const p = PROVIDERS[kind];
  if (!cfg?.clientId) throw new ProviderError(`Set up a ${p.label} app first: add its client id and secret in the settings. The README says how.`, { status: 409, code: 'NO_APP' });
  const q = new URLSearchParams({ client_id: cfg.clientId, redirect_uri: redirectUri, response_type: 'code', scope: p.scopes.join(' '), state, ...p.extra });
  if (loginHint) q.set('login_hint', loginHint);
  return `${tenant(p.authorize, cfg)}?${q}`;
}

async function tokenCall(kind, cfg, params, f) {
  const p = PROVIDERS[kind];
  const body = new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret ?? '', ...params });
  try {
    const t = await request(f, tenant(p.token, cfg), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(), label: p.label, tries: 2 });
    if (!t?.access_token) throw new ProviderError(`${p.label} didn't send an access token.`);
    return t;
  } catch (e) {
    if (e.status === 400 || e.status === 401) throw new ProviderError(`${p.label} turned down the sign-in. ${/invalid_grant|expired|revoked/i.test(e.message) ? 'Access was removed or has run out, so connect the account again.' : e.message.replace(/^.*?said: \d+\s*/, '')}`.trim(), { status: 401, code: 'AUTH' });
    throw e;
  }
}

/** Swaps the code from the redirect for tokens. */
export async function exchange(kind, cfg, { code, redirectUri }, f = globalThis.fetch, now = Date.now()) {
  const t = await tokenCall(kind, cfg, { grant_type: 'authorization_code', code, redirect_uri: redirectUri }, f);
  if (!t.refresh_token) throw new ProviderError(`${PROVIDERS[kind].label} didn't send a refresh token, so Pigeonhole couldn't keep the account connected. Remove Pigeonhole from the account's connected apps and try again.`, { status: 401, code: 'AUTH' });
  return { accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: now + (Number(t.expires_in) || 3600) * 1000 };
}

/** A token getter that refreshes a minute before the token runs out, and saves new tokens. */
export function tokens(kind, cfg, secrets, { save, f = globalThis.fetch, now = () => Date.now() } = {}) {
  let inflight = null;
  return async function accessToken(force = false) {
    if (!force && secrets.accessToken && secrets.expiresAt > now() + 60e3) return secrets.accessToken;
    inflight ??= (async () => {
      const t = await tokenCall(kind, cfg, { grant_type: 'refresh_token', refresh_token: secrets.refreshToken }, f);
      secrets.accessToken = t.access_token;
      secrets.expiresAt = now() + (Number(t.expires_in) || 3600) * 1000;
      if (t.refresh_token) secrets.refreshToken = t.refresh_token;
      await save?.(secrets);
      return secrets.accessToken;
    })().finally(() => { inflight = null; });
    return inflight;
  };
}

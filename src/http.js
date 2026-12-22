// JSON over HTTP for the Gmail and Microsoft Graph APIs: waits and tries again when the
// provider says to slow down, and turns errors into plain words.
import { ProviderError } from './shape.js';

export async function request(f, url, { method = 'GET', headers = {}, body, label = 'provider', log = () => {}, tries = 3, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), raw = false } = {}) {
  for (let i = 0; ; i++) {
    let res;
    try { res = await f(url, { method, headers, body }); } catch (e) {
      if (i < tries - 1) { await sleep(1000 * (i + 1)); continue; }
      throw new ProviderError(`Couldn't reach ${label}: ${e.message}`, { code: 'NETWORK', retryable: true });
    }
    if ((res.status === 429 || res.status === 503) && i < tries - 1) {
      const wait = Math.min(Number(res.headers.get('retry-after')) || 2 ** i * 2, 60);
      log('warn', `throttled, retry in ${wait}s`);
      await sleep(wait * 1000);
      continue;
    }
    if (res.status === 204) return null;
    if (raw && res.ok) return new Uint8Array(await res.arrayBuffer());
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (res.ok) return data ?? text;
    const msg = data?.error?.message ?? data?.error_description ?? (typeof data?.error === 'string' ? data.error : '') ?? '';
    if (res.status === 401) throw new ProviderError(`${label} didn't accept the sign-in. The account may need to be connected again.`, { status: 401, code: 'AUTH' });
    if (res.status === 404) throw new ProviderError(`${label} has no such message or folder.`, { status: 404, code: 'NOT_FOUND' });
    throw new ProviderError(`${label} said: ${res.status}${msg ? ` ${msg}` : ''}`, { status: res.status, retryable: res.status >= 500 || res.status === 429 });
  }
}

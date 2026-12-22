// The HTTP routes, shared by the server and the demo.
//   v1()         your app's API, with an API key
//   dashboard()  the dashboard's routes, after sign-in
import { InputError } from './store.js';

const ok = (data, status = 200) => ({ status, data });

/** Your app's API. Returns { status, data } (or { status, file } for an attachment), or null. */
export async function v1(ph, method, path, query, body) {
  let m;
  try {
    if (path === '/v1/accounts' && method === 'GET') return ok({ data: ph.state().accounts.map((a) => ({ id: a.id, email: a.email, provider: a.provider, status: a.status, lastSync: a.lastSync, lastError: a.lastError })) });
    if ((m = path.match(/^\/v1\/accounts\/([^/]+)\/folders$/)) && method === 'GET') return ok({ data: await ph.folders(decodeURIComponent(m[1])) });
    if (path === '/v1/messages' && method === 'GET') { const r = await ph.list(query); return ok({ data: r.messages, nextCursor: r.nextCursor }); }
    if (path === '/v1/messages/send' && method === 'POST') return ok(await ph.send(body), 202);
    if ((m = path.match(/^\/v1\/messages\/([^/]+)\/attachments\/([0-9.]+)$/)) && method === 'GET') return { status: 200, file: await ph.attachment(decodeURIComponent(m[1]), m[2]) };
    if ((m = path.match(/^\/v1\/messages\/([^/]+)$/))) {
      const id = decodeURIComponent(m[1]);
      if (method === 'GET') return ok(await ph.get(id));
      if (method === 'PATCH') { if (typeof body.unread !== 'boolean') throw new InputError('Send { "unread": true } or { "unread": false }.'); return ok(await ph.setUnread(id, body.unread)); }
    }
    if (path === '/v1/events' && method === 'GET') {
      let evs = ph.store.data.events.filter((e) => e.type !== 'test');
      if (query.type) evs = evs.filter((e) => e.type === query.type);
      if (query.account) { const a = ph.accountFor(query.account); evs = evs.filter((e) => e.account === a.id); }
      if (query.after) { const i = evs.findIndex((e) => e.id === query.after); if (i >= 0) evs = evs.slice(0, i); }
      return ok({ data: evs.slice(0, Math.min(Number(query.limit) || 50, 200)) });
    }
  } catch (e) {
    if (e instanceof InputError) return ok({ error: e.message }, e.status);
    throw e;
  }
  return null;
}

/** The dashboard's routes. checkSettings comes from providers/imap.js on the server. */
export async function dashboard(ph, method, path, body, { checkSettings } = {}) {
  let m;
  try {
    if (path === '/api/state' && method === 'GET') return ok(ph.state());
    if (path === '/api/accounts/imap' && method === 'POST') { if (!checkSettings) throw new InputError('IMAP accounts are added on the server.'); const a = await ph.addImap(body, checkSettings); return ok({ ...ph.state(), message: `Connected ${a.email}.` }, 201); }
    if ((m = path.match(/^\/api\/oauth\/(gmail|microsoft)$/)) && method === 'POST') return ok(ph.startOAuth(m[1], { loginHint: body.email }));
    if ((m = path.match(/^\/api\/accounts\/(acc_[a-z0-9]+)$/)) && method === 'DELETE') { ph.removeAccount(m[1]); return ok({ ...ph.state(), message: 'Removed. Pigeonhole no longer has its password or tokens.' }); }
    if ((m = path.match(/^\/api\/accounts\/(acc_[a-z0-9]+)\/sync$/)) && method === 'POST') { const evs = await ph.sync(ph.store.account(m[1])); return ok({ ...ph.state(), message: evs.length ? `${evs.filter((e) => e.type === 'message.new').length} new.` : 'Nothing new.' }); }
    if (path === '/api/keys' && method === 'POST') { const key = await ph.newKey(body.name); return ok({ ...ph.state(), key }, 201); }
    if ((m = path.match(/^\/api\/keys\/(key_[a-z0-9]+)$/)) && method === 'DELETE') { ph.store.removeKey(m[1]); return ok(ph.state()); }
    if (path === '/api/webhooks' && method === 'POST') { const w = ph.addWebhook(body); return ok({ ...ph.state(), secret: w.secret }, 201); }
    if ((m = path.match(/^\/api\/webhooks\/(wh_[a-z0-9]+)$/)) && method === 'DELETE') { ph.store.removeWebhook(m[1]); return ok(ph.state()); }
    if ((m = path.match(/^\/api\/webhooks\/(wh_[a-z0-9]+)\/test$/)) && method === 'POST') {
      const [d] = await ph.testWebhook(m[1]);
      return ok({ ...ph.state(), message: d?.status === 'delivered' ? `Delivered: your app answered ${d.lastStatus}.` : `It didn't arrive: ${d?.lastError ?? 'unknown'}. Pigeonhole will try again.` });
    }
    // The dashboard's API console runs your app's API as you, without a key.
    if (path === '/api/try' && method === 'POST') {
      const url = new URL(String(body.path ?? ''), 'http://x');
      if (!url.pathname.startsWith('/v1/')) throw new InputError('Try a /v1/ address.');
      const r = await v1(ph, String(body.method ?? 'GET').toUpperCase(), url.pathname, Object.fromEntries(url.searchParams), body.body ?? {});
      if (!r) return ok({ status: 404, data: { error: 'There\'s nothing at that address.' } });
      if (r.file) return ok({ status: 200, data: { filename: r.file.filename, contentType: r.file.contentType, size: r.file.size } });
      return ok({ status: r.status, data: r.data });
    }
  } catch (e) {
    if (e instanceof InputError) return ok({ error: e.message }, e.status);
    throw e;
  }
  return null;
}

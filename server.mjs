// Runs Pigeonhole.
//   /v1/...            your app's API, with an API key (Authorization: Bearer ph_...)
//   /oauth/callback    where Google and Microsoft send people back after they connect an account
//   /app/              the dashboard: accounts, API keys, webhooks, events and logs
// Settings:
//   PORT, HOST                     where to listen (default 127.0.0.1:8080; set HOST=0.0.0.0 on a server)
//   PIGEONHOLE_PASSWORD            your dashboard password (needed when not on your own computer)
//   PIGEONHOLE_SECRET              seals account passwords and tokens, and signs sign-ins. Keep it safe:
//                                  without it the saved accounts can't be opened. Made and kept in
//                                  the data folder if not set.
//   PIGEONHOLE_PUBLIC_URL          the https address of this server, for Google and Microsoft sign-in
//   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET           your Google app, for Gmail accounts
//   MICROSOFT_CLIENT_ID, MICROSOFT_CLIENT_SECRET     your Microsoft app, for Microsoft 365 and Outlook.com
//   MICROSOFT_TENANT               common (default), organizations, consumers, or your tenant id
//   PIGEONHOLE_POLL_SECONDS        how often to look for new mail (default 60)
//   PIGEONHOLE_ALLOW_HTTP_WEBHOOKS set to 1 to allow http:// webhook addresses on your own network
//   PIGEONHOLE_DATA_DIR            where accounts, keys and logs are kept (default ./data)
//   PIGEONHOLE_TRUST_PROXY         set to 1 behind a proxy such as Render's
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fileStore, InputError } from './src/store.js';
import { Pigeonhole } from './src/core.js';
import { v1, dashboard } from './src/api.js';
import { imapProvider, checkSettings } from './src/providers/imap.js';
import { gmailProvider } from './src/providers/gmail.js';
import { graphProvider } from './src/providers/graph.js';
import { sameText, loadSecret, sessions, readCookie, sessionCookie, limiter, COOKIE } from './src/auth.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.join(here, 'site');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const LOOPBACK = (ip) => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function staticFile(urlPath) {
  let rel;
  try { rel = decodeURIComponent(urlPath); } catch { return null; }
  if (rel.endsWith('/')) rel += 'index.html';
  const parts = rel.split('/').filter(Boolean);
  if (!parts.length || !['app', 'shared', 'fonts', 'logo.svg', 'favicon.svg', 'index.html', 'docs.css', 'example.png'].includes(parts[0])) return null;
  if (parts.some((p) => p === '..' || p.startsWith('.'))) return null;
  const file = path.join(SITE, ...parts);
  return file.startsWith(SITE + path.sep) ? file : null;
}

export async function createServer({ env = process.env, dataDir, log = console.log, now = () => Date.now(), fetch: f = globalThis.fetch, connect } = {}) {
  const dir = dataDir ?? env.PIGEONHOLE_DATA_DIR ?? path.join(here, 'data');
  const store = await fileStore(dir, { now });
  const password = env.PIGEONHOLE_PASSWORD || '';
  const trustProxy = env.PIGEONHOLE_TRUST_PROXY === '1';
  const secret = loadSecret(env, dir);
  const auth = sessions(secret, { now });
  const version = crypto.createHash('sha256').update(password).digest('hex').slice(0, 12);
  const loginLimit = limiter({ max: 10, windowMs: 15 * 60e3, now });
  const keyLimit = limiter({ max: 30, windowMs: 15 * 60e3, now });
  const makeProvider = (account, { secrets, accessToken, log: plog }) => {
    if (account.provider === 'imap') return imapProvider({ account, secrets, log: plog, connect });
    if (account.provider === 'gmail') return gmailProvider({ account, accessToken, fetch: f, log: plog });
    if (account.provider === 'microsoft') return graphProvider({ account, accessToken, fetch: f, log: plog, now });
    throw new InputError(`Pigeonhole doesn't know ${account.provider} accounts.`);
  };
  const ph = await Pigeonhole.create({
    store, secret: secret.toString('base64'), makeProvider, now, fetch: f,
    publicUrl: env.PIGEONHOLE_PUBLIC_URL || '',
    pollSeconds: Math.max(Number(env.PIGEONHOLE_POLL_SECONDS) || 60, 10),
    allowHttpWebhooks: env.PIGEONHOLE_ALLOW_HTTP_WEBHOOKS === '1',
    oauth: {
      gmail: { clientId: env.GOOGLE_CLIENT_ID || '', clientSecret: env.GOOGLE_CLIENT_SECRET || '' },
      microsoft: { clientId: env.MICROSOFT_CLIENT_ID || '', clientSecret: env.MICROSOFT_CLIENT_SECRET || '', tenant: env.MICROSOFT_TENANT || 'common' },
    },
  });

  const send = (res, status, data, extra = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
    res.end(JSON.stringify(data));
  };
  const remoteOf = (req) => (trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').pop().trim() || req.socket.remoteAddress : req.socket.remoteAddress);
  const signedIn = (req) => {
    const ses = auth.read(readCookie(req.headers.cookie, COOKIE));
    if (ses?.who === 'owner' && password && ses.version === version) return true;
    return !password && LOOPBACK(remoteOf(req)) && !(req.headers['x-forwarded-for'] && !trustProxy);
  };
  async function readJson(req, max = 200000) {
    const chunks = [];
    let total = 0;
    for await (const c of req) { total += c.length; if (total > max) throw new InputError(`That's over ${Math.round(max / 1e6)} MB.`, 413); chunks.push(c); }
    const t = Buffer.concat(chunks).toString('utf8');
    try { return JSON.parse(t || '{}'); } catch { throw new InputError("The request isn't valid JSON."); }
  }

  async function api(req, res, url) {
    const m = String(req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
    if (!m) return send(res, 401, { error: 'Send an API key in an Authorization: Bearer header. Make one in the dashboard, under API keys.' });
    const ip = remoteOf(req);
    const key = await ph.checkKey(m[1]);
    if (!key) { if (!keyLimit.take(ip)) return send(res, 429, { error: 'Too many wrong keys. Wait 15 minutes.' }); return send(res, 401, { error: 'That API key isn\'t right, or was deleted.' }); }
    const body = req.method === 'POST' || req.method === 'PATCH' ? await readJson(req, 30e6) : {};
    const r = await v1(ph, req.method, url.pathname.replace(/\/+$/, ''), Object.fromEntries(url.searchParams), body);
    if (!r) return send(res, 404, { error: 'There\'s nothing at that address. See the API reference in the README.' });
    if (r.file) {
      const name = r.file.filename.replace(/[^\w.() -]/g, '_');
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': r.file.content.length, 'Content-Disposition': `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(r.file.filename)}`, 'X-Content-Type': r.file.contentType, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      return res.end(Buffer.from(r.file.content));
    }
    return send(res, r.status, r.data);
  }

  async function oauthBack(req, res, url) {
    const page = (title, text, ok) => { res.writeHead(ok ? 302 : 400, ok ? { Location: `/app/#/accounts` } : { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" }); res.end(ok ? '' : `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title><body style="font:16px system-ui;max-width:560px;margin:60px auto;padding:0 20px"><h1>${esc(title)}</h1><p>${esc(text)}</p><p><a href="/app/#/accounts">Back to Pigeonhole</a></p>`); };
    try {
      const q = Object.fromEntries(url.searchParams);
      await ph.finishOAuth({ state: q.state, code: q.code, error: q.error });
      return page('Connected', '', true);
    } catch (e) { return page('That didn\'t connect', e instanceof InputError ? e.message : 'Something went wrong.', false); }
  }

  async function dash(req, res, url) {
    const method = req.method;
    const route = url.pathname.replace(/\/+$/, '');
    if (route === '/api/login' && method === 'POST') {
      if (req.headers['x-pigeonhole'] !== '1') return send(res, 403, { error: 'Sign in from the dashboard.' });
      if (!loginLimit.take(remoteOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes and try again.' });
      const b = await readJson(req, 10000);
      if (!password || !sameText(String(b.password ?? ''), password)) return send(res, 401, { error: password ? 'That password isn\'t right.' : 'Set PIGEONHOLE_PASSWORD to sign in from another device.' });
      return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(auth.make('owner', version), { secure: trustProxy || req.socket.encrypted, days: 30 }) });
    }
    if (route === '/api/logout' && method === 'POST') return send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', {}) });
    if (!signedIn(req)) return send(res, 401, { error: 'Please sign in.', passwordSet: Boolean(password) });
    if (method !== 'GET' && req.headers['x-pigeonhole'] !== '1') return send(res, 403, { error: 'Changes must come from the dashboard.' });
    const body = method === 'GET' || method === 'DELETE' ? {} : await readJson(req, 30e6);
    const r = await dashboard(ph, method, route, body, { checkSettings });
    if (r) return send(res, r.status, { passwordSet: Boolean(password), ...r.data });
    return send(res, 404, { error: 'Not found.' });
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/health') return send(res, 200, { ok: true });
      if (url.pathname.startsWith('/v1/')) return await api(req, res, url);
      if (url.pathname === '/oauth/callback') return await oauthBack(req, res, url);
      if (url.pathname.startsWith('/api/')) return await dash(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end(); }
      if (url.pathname === '/' || url.pathname === '/app') { res.writeHead(302, { Location: '/app/' }); return res.end(); }
      const file = staticFile(url.pathname);
      if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not found.'); }
      const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
      if (file.endsWith('.html')) headers['Content-Security-Policy'] = CSP;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      const status = e instanceof InputError ? e.status : 500;
      if (status === 500) log(e);
      if (res.headersSent) return res.end();
      send(res, status, { error: status === 500 ? 'Something went wrong.' : e.message });
    }
  });
  let timer = null;
  server.startClock = (ms = 15e3) => {
    const tick = () => ph.tick().catch((e) => log(e));
    timer = setInterval(tick, ms);
    timer.unref?.();
    setTimeout(tick, 3000).unref?.();
  };
  server.on('close', () => { clearInterval(timer); store.flush(); });
  Object.assign(server, { store, ph, password });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 8080;
  let server;
  try { server = await createServer(); } catch (e) { console.error(e.message); process.exit(1); }
  server.listen(port, process.env.HOST || '127.0.0.1', () => {
    console.log(`Pigeonhole is running at http://localhost:${port}/app/`);
    if (!server.password) console.log('  No PIGEONHOLE_PASSWORD set, so the dashboard only works from this computer.');
    if (!process.env.PIGEONHOLE_SECRET) console.log('  No PIGEONHOLE_SECRET set, so one was made and kept in the data folder. Back it up with the data.');
  });
  server.startClock();
  const stop = () => { server.store.flush(); process.exit(0); };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

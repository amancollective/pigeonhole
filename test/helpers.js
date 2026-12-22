import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { createServer } from '../server.mjs';
import { imapServer, smtpServer, fakeWeb, listen } from './fakes.js';

export const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

/** Starts Pigeonhole with pretend IMAP and SMTP servers, and pretend Google and Microsoft. */
export async function start({ env = {}, at = '2026-12-18T12:00:00Z' } = {}) {
  const dir = tmp('pigeonhole-');
  const clock = { t: Date.parse(at) };
  const imap = imapServer();
  const smtp = smtpServer();
  const imapPort = await listen(imap.server);
  const smtpPort = await listen(smtp.server);
  const web = fakeWeb();
  const sock = (port) => () => new Promise((res, rej) => { const s = net.connect({ host: '127.0.0.1', port }, () => res(s)); s.once('error', rej); });
  const logs = [];
  const server = await createServer({
    env: { PIGEONHOLE_SECRET: 'test-secret-0123456789', PIGEONHOLE_PUBLIC_URL: 'https://mail.acme.example', GOOGLE_CLIENT_ID: 'gid', GOOGLE_CLIENT_SECRET: 'secret', MICROSOFT_CLIENT_ID: 'mid', MICROSOFT_CLIENT_SECRET: 'secret', ...env },
    dataDir: dir, now: () => clock.t, log: (x) => logs.push(String(x?.stack ?? x)), fetch: web.fetch,
    connect: { imap: sock(imapPort), smtp: sock(smtpPort) },
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dash = async (method, route, body) => {
    const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', 'X-Pigeonhole': '1' }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, data: await res.json() };
  };
  let key = null;
  const api = async (method, route, body) => {
    if (!key) key = (await dash('POST', '/api/keys', { name: 'tests' })).data.key;
    const res = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: body ? JSON.stringify(body) : undefined });
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, data: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()), headers: res.headers };
  };
  const addImap = () => dash('POST', '/api/accounts/imap', { email: 'dana@lumen.example', name: 'Dana Ortiz', password: 'correct-password', imap: { host: 'imap.lumen.example', port: 993 }, smtp: { host: 'smtp.lumen.example', port: 465 } });
  /** Connects an account with Google or Microsoft, as the browser would. */
  const oauth = async (kind) => {
    const r = await dash('POST', `/api/oauth/${kind}`, {});
    const state = new URL(r.data.url).searchParams.get('state');
    const back = await fetch(`${base}/oauth/callback?state=${state}&code=good-code`, { redirect: 'manual' });
    return { start: r, back, state };
  };
  const stop = async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    for (const s of imap.sessions) s.destroy();
    imap.server.close(); smtp.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { server, ph: server.ph, base, dash, api, imap, smtp, web, clock, addImap, oauth, stop, logs, dir };
}
